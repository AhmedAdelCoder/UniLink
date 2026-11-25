
import 'dotenv/config';

import mongoose from 'mongoose';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import Comment from '../src/modules/feed/models/Comment.js';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

const ZERO_COUNTS = {
  like: 0,
  love: 0,
  celebrate: 0,
  support: 0,
  insightful: 0,
  funny: 0,
};

// reaction_counts.like = old like_count (every old like is a "like")
const reactionCountsFromLikeCount = {
  $set: {
    reaction_counts: {
      ...ZERO_COUNTS,
      like: { $ifNull: ['$like_count', 0] },
    },
  },
};

const log = (label: string, r: { modifiedCount: number }) =>
  console.log(`${label}: ${r.modifiedCount}`);

const POST_DEFAULTS = {
  share_count: 0,
  shared_post_id: null,
  type: 'post',
  job_id: null,
  edited_at: null,
};

const COMMENT_DEFAULTS = {
  is_deleted: false,
  reply_to_comment_id: null,
  reply_to_user_id: null,
  edited_at: null,
};

// One updateMany per field, so each field is filled only where it is
// missing and existing values are never overwritten.
const fillMissing = async (
  label: string,
  col: typeof Post.collection,
  defaults: Record<string, unknown>
) => {
  for (const [field, value] of Object.entries(defaults)) {
    log(
      `${label}.${field}`,
      await col.updateMany(
        { [field]: { $exists: false } },
        { $set: { [field]: value } }
      )
    );
  }
};

export async function migrate() {
  // 1) Likes -> reaction type "like"
  log(
    'likes.type',
    await Like.collection.updateMany(
      { type: { $exists: false } },
      { $set: { type: 'like' } }
    )
  );

  // 2) Posts
  log(
    'posts.reaction_counts',
    await Post.collection.updateMany(
      { reaction_counts: { $exists: false } },
      [reactionCountsFromLikeCount]
    )
  );

  log(
    'posts.image_urls',
    await Post.collection.updateMany(
      { image_urls: { $exists: false } },
      [
        {
          $set: {
            image_urls: {
              $cond: [
                { $ne: [{ $ifNull: ['$image_url', ''] }, ''] },
                ['$image_url'],
                [],
              ],
            },
          },
        },
      ]
    )
  );

  await fillMissing('posts', Post.collection, POST_DEFAULTS);

  // 3) Comments
  log(
    'comments.reaction_counts',
    await Comment.collection.updateMany(
      { reaction_counts: { $exists: false } },
      [reactionCountsFromLikeCount]
    )
  );

  await fillMissing('comments', Comment.collection, COMMENT_DEFAULTS);

  log(
    'comments.reply_count (init)',
    await Comment.collection.updateMany(
      { reply_count: { $exists: false } },
      { $set: { reply_count: 0 } }
    )
  );

  // 4) reply_count = real number of replies per top-level comment
  const counts = await Comment.collection
    .aggregate([
      { $match: { parent_comment_id: { $ne: null } } },
      { $group: { _id: '$parent_comment_id', n: { $sum: 1 } } },
    ])
    .toArray();

  let fixed = 0;

  for (let i = 0; i < counts.length; i += 500) {
    const ops = counts.slice(i, i + 500).map((c) => ({
      updateOne: {
        filter: { _id: c._id },
        update: { $set: { reply_count: c.n } },
      },
    }));

    const r = await Comment.collection.bulkWrite(ops);
    fixed += r.modifiedCount;
  }

  console.log(`comments.reply_count (recount): ${fixed}`);

  // 5) Build the new indexes, drop the ones removed from the schemas
  await Like.syncIndexes();
  await Post.syncIndexes();
  await Comment.syncIndexes();

  console.log('indexes synced');
}

async function main() {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error(
      'MONGODB_URI is missing. Check your backend/.env file'
    );
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to run the feed v2 migration with NODE_ENV=production'
    );
  }

  await mongoose.connect(uri);
  console.log('db:', mongoose.connection.name);

  try {
    await migrate();

    for (const [name, model] of [
      ['likes', Like],
      ['posts', Post],
      ['comments', Comment],
    ] as const) {
      console.log(
        `${name}: total=${await model.collection.countDocuments()}`
      );
    }

    console.log('feed v2 migration done');
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error('migration failed:', err);
    process.exit(1);
  });
}
