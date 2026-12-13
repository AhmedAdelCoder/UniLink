import { Router } from "express";

import {
  getFeedController,
  createPostController,
  updatePostController,
  likePostController,
  unlikePostController,
  createCommentController,
  getCommentsController,
  likeCommentController,
  unlikeCommentController,
  deletePostController,
  editCommentController,
  deleteCommentController,
  getRepliesController,
  setCommentReactionController,
  removeCommentReactionController,
  removePostReactionController,
  setPostReactionController,
  getPostReactionsController,
} from "./feed.controller.js";

import { authMiddleware } from "../../middlewares/authmiddleware.js";
import { validate } from "../../middlewares/validation.js";

import {
  getFeedQuerySchema,
  createPostSchema,
  updatePostSchema,
  postIdParamSchema,
  createCommentSchema,
  getCommentsQuerySchema,
  updateCommentSchema,
  getRepliesQuerySchema,
  commentIdParamSchema,
  setReactionSchema,
  getReactionsQuerySchema,
} from "./feed.validation.js";

const router = Router();

router.use(authMiddleware());

router.patch(
  "/comments/:commentId",
  validate(commentIdParamSchema, "params"),
  validate(updateCommentSchema, "body"),
  editCommentController,
);
router.delete(
  "/comments/:commentId",
  validate(commentIdParamSchema, "params"),
  deleteCommentController,
);
router.get(
  "/comments/:commentId/replies",
  validate(commentIdParamSchema, "params"),
  validate(getRepliesQuerySchema, "query"),
  getRepliesController,
);

//============= Post ==================
router.get("/", validate(getFeedQuerySchema, "query"), getFeedController);

router.post("/", validate(createPostSchema, "body"), createPostController);

router.post(
  "/:postId/like",
  validate(postIdParamSchema, "params"),
  likePostController,
);

router.delete(
  "/:postId/like",
  validate(postIdParamSchema, "params"),
  unlikePostController,
);

router.patch(
  "/:postId",
  validate(postIdParamSchema, "params"),
  validate(updatePostSchema, "body"),
  updatePostController,
);

router.delete(
  "/:postId",
  validate(postIdParamSchema, "params"),
  deletePostController
);

//============= Comment ===============

router.post(
  "/:postId/comments",
  validate(postIdParamSchema, "params"),
  validate(createCommentSchema, "body"),
  createCommentController,
);

router.get(
  "/:postId/comments",
  validate(postIdParamSchema, "params"),
  validate(getCommentsQuerySchema, "query"),
  getCommentsController,
);
//======= like and Unilike ==========
router.post(
  "/comments/:commentId/like",
  validate(commentIdParamSchema, "params"),
  likeCommentController,
);

router.delete(
  "/comments/:commentId/like",
  validate(commentIdParamSchema, "params"),
  unlikeCommentController,
);

//============ Reaction ==================
router.put(
  "/comments/:commentId/reaction",
  validate(commentIdParamSchema, "params"),
  validate(setReactionSchema, "body"),
  setCommentReactionController,
);
router.delete(
  "/comments/:commentId/reaction",
  validate(commentIdParamSchema, "params"),
  removeCommentReactionController,
);
router.put(
  "/:postId/reaction",
  validate(postIdParamSchema, "params"),
  validate(setReactionSchema, "body"),
  setPostReactionController,
);
router.delete(
  "/:postId/reaction",
  validate(postIdParamSchema, "params"),
  removePostReactionController,
);

router.get(
  "/:postId/reactions",
  validate(postIdParamSchema, "params"),
  validate(getReactionsQuerySchema, "query"),
  getPostReactionsController,
);

export default router;
