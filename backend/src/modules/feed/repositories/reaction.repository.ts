import { Types, type ClientSession, type Model } from 'mongoose';
import Like from '../models/Like.js';
import Post from '../models/Post.js';
import Comment from '../models/Comment.js';
import {
  isReactionType,
  type ReactionCounts,
  type ReactionType,
} from '../reaction.constants.js';
import { findCommentById, isPostActive } from './comment.repository.js';

type Id = string | Types.ObjectId;

export type ReactionTarget = { kind: 'post' | 'comment'; id: Id };
export type CounterDeltas = {
  total: number;
  byType: Partial<Record<ReactionType, number>>;
};
export type CounterSnapshot = {
  like_count: number;
  reaction_counts: Partial<ReactionCounts>;
};

function objectId(id: Id): Types.ObjectId | null {
  if (id instanceof Types.ObjectId) return id;
  return typeof id === 'string' && /^[\da-f]{24}$/i.test(id)
    ? new Types.ObjectId(id)
    : null;
}

const withSession = (session?: ClientSession) => (session ? { session } : {});

const modelOf = (kind: ReactionTarget['kind']) =>
  (kind === 'post' ? Post : Comment) as unknown as Model<any>;

const likeFilter = (
  userId: string,
  kind: ReactionTarget['kind'],
  _id: Types.ObjectId,
) =>
  kind === 'post'
    ? { user_id: userId, post_id: _id }
    : { user_id: userId, comment_id: _id };

// Why: one atomic upsert tells us the previous type (null = first reaction),
// which is exactly what the counters need to move by.
export async function upsertReaction(
  input: { userId: string; target: ReactionTarget; type: ReactionType },
  session?: ClientSession,
): Promise<{ previous: ReactionType | null } | null> {
  if (!isReactionType(input.type)) {
    throw new TypeError(`Invalid reaction type: ${String(input.type)}`);
  }
  const _id = objectId(input.target.id);
  if (!_id) return null;
  const previous = await Like.findOneAndUpdate(
    likeFilter(input.userId, input.target.kind, _id),
    { $set: { type: input.type } },
    { ...withSession(session), upsert: true, returnDocument: 'before' },
  )
    .select('type')
    .lean()
    .exec();
  return { previous: previous ? (previous.type ?? 'like') : null };
}

// Returns the removed type, or null when the user had no reaction.
export async function deleteReaction(
  input: { userId: string; target: ReactionTarget },
  session?: ClientSession,
): Promise<ReactionType | null> {
  const _id = objectId(input.target.id);
  if (!_id) return null;
  const deleted = await Like.findOneAndDelete(
    likeFilter(input.userId, input.target.kind, _id),
    withSession(session),
  )
    .select('type')
    .lean()
    .exec();
  return deleted ? (deleted.type ?? 'like') : null;
}

// Standalone-mode compensation: put the Like back the way it was.
export async function restoreReaction(
  input: {
    userId: string;
    target: ReactionTarget;
    previous: ReactionType | null;
  },
  session?: ClientSession,
): Promise<void> {
  const _id = objectId(input.target.id);
  if (!_id) return;
  const filter = likeFilter(input.userId, input.target.kind, _id);
  if (input.previous === null) {
    await Like.deleteOne(filter, withSession(session)).exec();
    } else {
    await Like.updateOne(
      filter,
      { $set: { type: input.previous } },
      { ...withSession(session), upsert: true },
    ).exec();
  }
}

export async function findReactionType(
  userId: string,
  target: ReactionTarget,
  session?: ClientSession,
): Promise<ReactionType | null> {
  const _id = objectId(target.id);
  if (!_id) return null;
  const like = await Like.findOne(
    likeFilter(userId, target.kind, _id),
    'type',
    withSession(session),
  )
    .lean()
    .exec();
  return like ? (like.type ?? 'like') : null;
}

// Active = post not tombstoned; comment not soft-deleted AND its post active.
export async function isReactionTargetActive(
  target: ReactionTarget,
  session?: ClientSession,
): Promise<boolean> {
  if (target.kind === 'post') return isPostActive(target.id, session);
  const comment = await findCommentById(target.id, session);
  if (!comment || comment.is_deleted) return false;
  return isPostActive(comment.post_id, session);
}

// One atomic update for like_count + reaction_counts.<type>.
// Each field is floored at 0 so drift can never produce negative counters.
export async function applyCounterDeltas(
  input: {
    target: ReactionTarget;
    deltas: CounterDeltas;
    requireActive: boolean;
  },
  session?: ClientSession,
): Promise<CounterSnapshot | null> {
  const _id = objectId(input.target.id);
  if (!_id) return null;

  const set: Record<string, unknown> = {};
  const bump = (path: string, delta: number) => {
    set[path] = { $max: [0, { $add: [{ $ifNull: [`$${path}`, 0] }, delta] }] };
  };

  if (!Number.isInteger(input.deltas.total)) {
    throw new TypeError('total delta must be an integer');
  }
  if (input.deltas.total !== 0) bump('like_count', input.deltas.total);

  for (const [type, delta] of Object.entries(input.deltas.byType)) {
    if (!isReactionType(type)) {
      throw new TypeError(`Invalid reaction type: ${type}`);
    }
    if (delta === undefined || delta === 0) continue;
    if (!Number.isInteger(delta)) {
      throw new TypeError('reaction delta must be an integer');
    }
    bump(`reaction_counts.${type}`, delta);
  }

  const kind = input.target.kind;
  const filter =
    kind === 'post'
      ? input.requireActive
        ? { _id, deleted_at: null }
        : { _id }
      : input.requireActive
        ? { _id, is_deleted: { $ne: true } }
        : { _id };

  const model = modelOf(kind);
  const projection = 'like_count reaction_counts';
  const doc = Object.keys(set).length
    ? await model
        .findOneAndUpdate(filter, [{ $set: set }], {
          ...withSession(session),
          returnDocument: 'after',
          updatePipeline: true,
        })
        .select(projection)
        .lean()
        .exec()
    : await model
        .findOne(filter, projection, withSession(session))
        .lean()
        .exec();

  return doc
    ? { like_count: doc.like_count ?? 0, reaction_counts: doc.reaction_counts ?? {} }
    : null;
}