import { AppError } from '../../utils/AppError.js';
import { isMongoDuplicateKeyError } from '../../utils/isMongoDuplicateKeyError.js';
import {
  runInTransaction,
  type TransactionOptions,
} from '../../utils/transaction.js';
import { toReactionCounts } from './mappers/feed.mapper.js';
import type { ReactionType } from './reaction.constants.js';
import {
  applyCounterDeltas,
  deleteReaction,
  isReactionTargetActive,
  restoreReaction,
  upsertReaction,
  type CounterDeltas,
  type CounterSnapshot,
  type ReactionTarget,
} from './repositories/reaction.repository.js';

export type ReactionResult = {
  my_reaction: ReactionType | null;
  like_count: number;
  reaction_counts: ReturnType<typeof toReactionCounts>;
};

const notFound = (kind: ReactionTarget['kind']) =>
  new AppError(kind === 'post' ? 'Post not found' : 'Comment not found', 404);

const toResult = (
  myReaction: ReactionType | null,
  snapshot: CounterSnapshot,
): ReactionResult => ({
  my_reaction: myReaction,
  like_count: snapshot.like_count,
  reaction_counts: toReactionCounts(snapshot.reaction_counts),
});

// Why: the counters must move by exactly what the Like document did.
// first reaction -> +1 total, +1 type | same type -> nothing |
// type change -> total unchanged, old -1, new +1.
const deltasFor = (
  previous: ReactionType | null,
  next: ReactionType,
): CounterDeltas => {
  const byType: CounterDeltas['byType'] = {};
  if (previous === null) {
    byType[next] = 1;
    return { total: 1, byType };
  }
  if (previous === next) return { total: 0, byType };
  byType[previous] = -1;
  byType[next] = 1;
  return { total: 0, byType };
};

// Why: two concurrent first-time upserts by the same user can collide on the
// unique (user_id, target) index. The loser just retries and finds the winner's
// document. Nothing else has been changed at that point, so a retry is safe.
async function retryOnDuplicate<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (!isMongoDuplicateKeyError(error)) throw error;
    return fn();
  }
}

async function compensate(
  step: string,
  context: Record<string, unknown>,
  fn: () => Promise<unknown>,
) {
  try {
    await fn();
  } catch (error) {
    console.error('[Reaction] Compensation failed', { step, ...context, error });
  }
}

async function setReaction(
  userId: string,
  target: ReactionTarget,
  type: ReactionType,
  options?: TransactionOptions,
): Promise<ReactionResult> {
  return retryOnDuplicate(() =>
    runInTransaction(async (session) => {
      const s = session ?? undefined;
      if (!(await isReactionTargetActive(target, s))) throw notFound(target.kind);

      const upserted = await upsertReaction({ userId, target, type }, s);
      if (!upserted) throw notFound(target.kind);
      const { previous } = upserted;

      try {
        const snapshot = await applyCounterDeltas(
          { target, deltas: deltasFor(previous, type), requireActive: true },
          s,
        );
        if (!snapshot) throw notFound(target.kind);
        return toResult(type, snapshot);
      } catch (error) {
        // A transaction rolls everything back by itself; standalone must undo the Like.
        if (!session) {
          await compensate(
            'restoreReaction',
            { userId, target: target.kind, targetId: String(target.id) },
            () => restoreReaction({ userId, target, previous }),
          );
        }
        throw error;
      }
    }, options),
  );
}

async function removeReaction(
  userId: string,
  target: ReactionTarget,
  options?: TransactionOptions,
): Promise<ReactionResult> {
  return runInTransaction(async (session) => {
    const s = session ?? undefined;
    if (!(await isReactionTargetActive(target, s))) throw notFound(target.kind);

    const removed = await deleteReaction({ userId, target }, s);

    const byType: CounterDeltas['byType'] = {};
    if (removed) byType[removed] = -1;
    const deltas: CounterDeltas = { total: removed ? -1 : 0, byType };

    try {
      // requireActive=false: a decrement must still land if the target was
      // tombstoned a moment ago, otherwise the counters would drift.
      const snapshot = await applyCounterDeltas(
        { target, deltas, requireActive: false },
        s,
      );
      if (!snapshot) throw notFound(target.kind);
      return toResult(null, snapshot);
    } catch (error) {
      if (!session && removed) {
        await compensate(
          'restoreReaction',
          { userId, target: target.kind, targetId: String(target.id) },
          () => restoreReaction({ userId, target, previous: removed }),
        );
      }
      throw error;
    }
  }, options);
}

export const setPostReaction = (
  userId: string,
  postId: string,
  type: ReactionType,
  options?: TransactionOptions,
) => setReaction(userId, { kind: 'post', id: postId }, type, options);

export const removePostReaction = (
  userId: string,
  postId: string,
  options?: TransactionOptions,
) => removeReaction(userId, { kind: 'post', id: postId }, options);

export const setCommentReaction = (
  userId: string,
  commentId: string,
  type: ReactionType,
  options?: TransactionOptions,
) => setReaction(userId, { kind: 'comment', id: commentId }, type, options);

export const removeCommentReaction = (
  userId: string,
  commentId: string,
  options?: TransactionOptions,
) => removeReaction(userId, { kind: 'comment', id: commentId }, options);