import 'dotenv/config';
import mongoose from 'mongoose';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import Comment from '../src/modules/feed/models/Comment.js';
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
const log = (label, r) => console.log(`${label}: ${r.modifiedCount}`);
async function migrate() {
    // 1) Likes -> reaction type "like"
    log('likes.type', await Like.collection.updateMany({ type: { $exists: false } }, { $set: { type: 'like' } }));
    // 2) Posts
    log('posts.reaction_counts', await Post.collection.updateMany({ reaction_counts: { $exists: false } }, [reactionCountsFromLikeCount]));
    log('posts.image_urls', await Post.collection.updateMany({ image_urls: { $exists: false } }, [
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
    ]));
    log('posts.defaults', await Post.collection.updateMany({ type: { $exists: false } }, {
        $set: {
            share_count: 0,
            shared_post_id: null,
            type: 'post',
            job_id: null,
            edited_at: null,
        },
    }));
    // 3) Comments
    log('comments.reaction_counts', await Comment.collection.updateMany({ reaction_counts: { $exists: false } }, [reactionCountsFromLikeCount]));
    log('comments.defaults', await Comment.collection.updateMany({ is_deleted: { $exists: false } }, {
        $set: {
            is_deleted: false,
            reply_to_comment_id: null,
            reply_to_user_id: null,
            edited_at: null,
        },
    }));
    log('comments.reply_count (init)', await Comment.collection.updateMany({ reply_count: { $exists: false } }, { $set: { reply_count: 0 } }));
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
        throw new Error('MONGODB_URI is missing. Check your backend/.env file');
    }
    await mongoose.connect(uri);
    try {
        await migrate();
        console.log('feed v2 migration done');
    }
    finally {
        await mongoose.disconnect();
    }
}
