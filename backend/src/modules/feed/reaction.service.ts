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
  findReactionsPage,
  isReactionTargetActive,
  rollbackReaction,
  restoreDeletedReaction,
  upsertReaction,
  type CounterDeltas,
  type CounterSnapshot,
  type ReactionTarget,
} from './repositories/reaction.repository.js';

import prisma from '../../config/postgres.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { isPostActive } from './repositories/comment.repository.js';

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

async function compensateSetFailure(
  context: Record<string, unknown>,
  input: {
    userId: string;
    target: ReactionTarget;
    previous: ReactionType | null;
    revision: number;
    type: ReactionType;
  },
) {
  try {
    const rolledBack = await rollbackReaction({
      userId: input.userId,
      target: input.target,
      previous: input.previous,
      expectedRevision: input.revision,
    });
    if (!rolledBack) {
      // A newer Like mutation observed this PUT, so keep its state and account for
      // this PUT's delta in the commutative counter sequence instead of overwriting it.
      const snapshot = await applyCounterDeltas(
        {
          target: input.target,
          deltas: deltasFor(input.previous, input.type),
          requireActive: false,
        },
      );
      if (!snapshot) throw notFound(input.target.kind);
    }
  } catch (error) {
    console.error('[Reaction] Compensation failed', { step: 'rollbackReaction', ...context, error });
  }
}

async function compensateDeleteFailure(
  context: Record<string, unknown>,
  input: {
    userId: string;
    target: ReactionTarget;
    deleted: NonNullable<Awaited<ReturnType<typeof deleteReaction>>>;
  },
) {
  try {
    const restored = await restoreDeletedReaction(input);
    if (!restored) {
      // A newer Like now occupies the unique key. Preserve it and include the
      // failed delete's delta so the final counters still match the operation history.
      const snapshot = await applyCounterDeltas({
        target: input.target,
        deltas: { total: -1, byType: { [input.deleted.type]: -1 } },
        requireActive: false,
      });
      if (!snapshot) throw notFound(input.target.kind);
    }
  } catch (error) {
    console.error('[Reaction] Compensation failed', { step: 'restoreDeletedReaction', ...context, error });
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
      const { previous, revision } = upserted;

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
          await compensateSetFailure(
            { userId, target: target.kind, targetId: String(target.id) },
            { userId, target, previous, revision, type },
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
    if (removed) byType[removed.type] = -1;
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
        await compensateDeleteFailure(
          { userId, target: target.kind, targetId: String(target.id) },
          { userId, target, deleted: removed },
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


export async function getPostReactions(
  postId: string,
  query: { type?: ReactionType; limit: number; cursor?: string },
) {
  if (!(await isPostActive(postId))) throw new AppError('Post not found', 404);
  const after = query.cursor ? decodeCursor(query.cursor) : undefined;

  const rows = await findReactionsPage({
    postId,
    type: query.type,
    after,
    limit: query.limit + 1,
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;

  const ids = [...new Set(page.map((row) => row.user_id))];
  const users = ids.length
    ? await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, fullName: true, photoUrl: true },
      })
    : [];
  const byId = new Map(
    users.map((user) => [
      user.id,
      { id: user.id, fullName: user.fullName, photoUrl: user.photoUrl },
    ]),
  );

  const last = page[page.length - 1];
  return {
    items: page.map((row) => ({
      user: byId.get(row.user_id) ?? null,
      type: (row.type ?? 'like') as ReactionType,
      created_at: row.created_at,
    })),
    next_cursor: hasMore && last ? encodeCursor(last) : null,
  };
}
