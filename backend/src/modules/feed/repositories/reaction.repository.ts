import { Types, type ClientSession, type Model } from "mongoose";
import Like from "../models/Like.js";
import Post from "../models/Post.js";
import Comment from "../models/Comment.js";
import {
  isReactionType,
  type ReactionCounts,
  type ReactionType,
} from "../reaction.constants.js";
import { findCommentById, isPostActive } from "./comment.repository.js";
import { isMongoDuplicateKeyError } from "../../../utils/isMongoDuplicateKeyError.js";

type Id = string | Types.ObjectId;

export type ReactionTarget = { kind: "post" | "comment"; id: Id };
export type CounterDeltas = {
  total: number;
  byType: Partial<Record<ReactionType, number>>;
};
export type CounterSnapshot = {
  like_count: number;
  reaction_counts: Partial<ReactionCounts>;
};

export type DeletedReaction = {
  type: ReactionType;
  revision: number;
  createdAt: Date;
};

function objectId(id: Id): Types.ObjectId | null {
  if (id instanceof Types.ObjectId) return id;
  return typeof id === "string" && /^[\da-f]{24}$/i.test(id)
    ? new Types.ObjectId(id)
    : null;
}

const withSession = (session?: ClientSession) => (session ? { session } : {});

const modelOf = (kind: ReactionTarget["kind"]) =>
  (kind === "post" ? Post : Comment) as unknown as Model<any>;

const likeFilter = (
  userId: string,
  kind: ReactionTarget["kind"],
  _id: Types.ObjectId,
) =>
  kind === "post"
    ? { user_id: userId, post_id: _id }
    : { user_id: userId, comment_id: _id };

// Why: one atomic upsert tells us the previous type (null = first reaction),
// which is exactly what the counters need to move by.
export async function upsertReaction(
  input: { userId: string; target: ReactionTarget; type: ReactionType },
  session?: ClientSession,
): Promise<{ previous: ReactionType | null; revision: number } | null> {
  if (!isReactionType(input.type)) {
    throw new TypeError(`Invalid reaction type: ${String(input.type)}`);
  }
  const _id = objectId(input.target.id);
  if (!_id) return null;
  const previous = await Like.findOneAndUpdate(
    likeFilter(input.userId, input.target.kind, _id),
    { $set: { type: input.type }, $inc: { __v: 1 } },
    { ...withSession(session), upsert: true, returnDocument: "before" },
  )
    .select("type __v")
    .lean()
    .exec();
  return {
    previous: previous ? (previous.type ?? "like") : null,
    // __v is incremented in the same atomic write. A missing legacy version starts at 0.
    revision: (previous?.__v ?? 0) + 1,
  };
}

// Returns the removed state, or null when the user had no reaction.
export async function deleteReaction(
  input: { userId: string; target: ReactionTarget },
  session?: ClientSession,
): Promise<DeletedReaction | null> {
  const _id = objectId(input.target.id);
  if (!_id) return null;
  const deleted = await Like.findOneAndDelete(
    likeFilter(input.userId, input.target.kind, _id),
    withSession(session),
  )
    .select("type __v created_at")
    .lean()
    .exec();
  return deleted
    ? {
        type: deleted.type ?? "like",
        revision: deleted.__v ?? 0,
        createdAt: deleted.created_at,
      }
    : null;
}

// Roll back a PUT only if its atomic write is still the latest write to this Like.
// The version check prevents stale compensation from undoing a newer same-user PUT.
export async function rollbackReaction(
  input: {
    userId: string;
    target: ReactionTarget;
    previous: ReactionType | null;
    expectedRevision: number;
  },
  session?: ClientSession,
): Promise<boolean> {
  const _id = objectId(input.target.id);
  if (!_id) return false;
  const filter = {
    ...likeFilter(input.userId, input.target.kind, _id),
    __v: input.expectedRevision,
  };
  if (input.previous === null) {
    const result = await Like.deleteOne(filter, withSession(session)).exec();
    return result.deletedCount > 0;
  }
  const result = await Like.updateOne(
    filter,
    { $set: { type: input.previous }, $inc: { __v: 1 } },
    withSession(session),
  ).exec();
  return result.modifiedCount > 0;
}

// Restore a deleted Like only when no newer reaction now occupies the unique key.
// On a duplicate-key race, the newer Like wins and the caller can account for the
// original delete delta instead of overwriting that state.
export async function restoreDeletedReaction(input: {
  userId: string;
  target: ReactionTarget;
  deleted: DeletedReaction;
}): Promise<boolean> {
  const _id = objectId(input.target.id);
  if (!_id) return false;
  const filter = likeFilter(input.userId, input.target.kind, _id);
  try {
    const result = await Like.updateOne(
      filter,
      {
        $setOnInsert: {
          type: input.deleted.type,
          created_at: input.deleted.createdAt,
          __v: input.deleted.revision,
        },
      },
      { upsert: true },
    ).exec();
    return result.upsertedCount > 0;
  } catch (error) {
    if (isMongoDuplicateKeyError(error)) return false;
    throw error;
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
    "type",
    withSession(session),
  )
    .lean()
    .exec();
  return like ? (like.type ?? "like") : null;
}

// Active = post not tombstoned; comment not soft-deleted AND its post active.
export async function isReactionTargetActive(
  target: ReactionTarget,
  session?: ClientSession,
): Promise<boolean> {
  if (target.kind === "post") return isPostActive(target.id, session);
  const comment = await findCommentById(target.id, session);
  if (!comment || comment.is_deleted) return false;
  return isPostActive(comment.post_id, session);
}

// Stored counters may be transiently negative while concurrent same-user changes land
// out of order; reads never report a negative number.
const clampCounts = (counts: Partial<ReactionCounts> | undefined) => {
  const out: Partial<ReactionCounts> = {};
  for (const [type, value] of Object.entries(counts ?? {})) {
    out[type as ReactionType] = Math.max(0, Number(value) || 0);
  }
  return out;
};

// One atomic update for like_count + reaction_counts.<type>.
// Deltas are plain additions (no floor) so they commute: concurrent changes made by the
// same user add up correctly in any arrival order. The returned snapshot is clamped.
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
    set[path] = { $add: [{ $ifNull: [`$${path}`, 0] }, delta] };
  };

  if (!Number.isInteger(input.deltas.total)) {
    throw new TypeError("total delta must be an integer");
  }
  if (input.deltas.total !== 0) bump("like_count", input.deltas.total);

  for (const [type, delta] of Object.entries(input.deltas.byType)) {
    if (!isReactionType(type)) {
      throw new TypeError(`Invalid reaction type: ${type}`);
    }
    if (delta === undefined || delta === 0) continue;
    if (!Number.isInteger(delta)) {
      throw new TypeError("reaction delta must be an integer");
    }
    bump(`reaction_counts.${type}`, delta);
  }

  const kind = input.target.kind;
  const filter =
    kind === "post"
      ? input.requireActive
        ? { _id, deleted_at: null }
        : { _id }
      : input.requireActive
        ? { _id, is_deleted: { $ne: true } }
        : { _id };

  const model = modelOf(kind);
  const projection = "like_count reaction_counts";
  const doc = Object.keys(set).length
    ? await model
        .findOneAndUpdate(filter, [{ $set: set }], {
          ...withSession(session),
          returnDocument: "after",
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
    ? {
        like_count: Math.max(0, doc.like_count ?? 0),
        reaction_counts: clampCounts(doc.reaction_counts),
      }
    : null;
}

// Newest first. A legacy Like without a type counts as "like".
export async function findReactionsPage(
  input: {
    postId: Id;
    type?: ReactionType;
    after?: { date: Date; id: Types.ObjectId };
    limit: number;
  },
  session?: ClientSession,
) {
  const post_id = objectId(input.postId);
  if (!post_id) return [];

  const and: Record<string, unknown>[] = [{ post_id }];
  if (input.type) {
    and.push({
      type: input.type === "like" ? { $in: ["like", null] } : input.type,
    });
  }
  if (input.after) {
    and.push({
      $or: [
        { created_at: { $lt: input.after.date } },
        { created_at: input.after.date, _id: { $lt: input.after.id } },
      ],
    });
  }

  return Like.find(
    { $and: and },
    "user_id type created_at",
    withSession(session),
  )
    .sort({ created_at: -1, _id: -1 })
    .limit(input.limit)
    .lean()
    .exec();
}
