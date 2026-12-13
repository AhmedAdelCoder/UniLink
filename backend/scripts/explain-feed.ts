import 'dotenv/config';
import mongoose from 'mongoose';
import Post from '../src/modules/feed/models/Post.js';
import process from 'process';

async function main() {
  await mongoose.connect(process.env.MONGODB_URI as string);
  console.log('db:', mongoose.connection.name);

  const exp = await Post.collection
    .find({ deleted_at: null })
    .sort({ created_at: -1, _id: -1 })
    .limit(21)
    .explain('executionStats');

  const s = exp.executionStats;
  console.log('stage plan:', JSON.stringify(exp.queryPlanner.winningPlan));
  console.log('nReturned:', s.nReturned, 'keysExamined:', s.totalKeysExamined, 'docsExamined:', s.totalDocsExamined);
  await mongoose.disconnect();
}
main();