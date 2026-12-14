import type { RequestHandler } from "express";
import * as service from "./connections.service.js";
import type { ListQuery } from "./connections.validation.js";

const params = (req: Parameters<RequestHandler>[0]) =>
  req.validated!.params as { userId?: string; id?: string };
const query = (req: Parameters<RequestHandler>[0]) =>
  req.validated!.query as ListQuery;
export const sendRequest: RequestHandler = async (req, res) =>
  res
    .status(201)
    .json({
      success: true,
      data: await service.sendRequest(req.user!.userId, req.body.receiverId),
    });
export const acceptRequest: RequestHandler = async (req, res) =>
  res.json({
    success: true,
    data: await service.acceptRequest(req.user!.userId, params(req).id!),
  });
export const rejectRequest: RequestHandler = async (req, res) =>
  res.json({
    success: true,
    data: await service.rejectRequest(req.user!.userId, params(req).id!),
  });
export const cancelRequest: RequestHandler = async (req, res) => {
  await service.cancelRequest(req.user!.userId, params(req).id!);
  res.json({ success: true, data: { cancelled: true } });
};
export const removeConnection: RequestHandler = async (req, res) => {
  await service.removeConnection(req.user!.userId, params(req).userId!);
  res.json({ success: true, data: { removed: true } });
};
export const getConnections: RequestHandler = async (req, res) => {
  const q = query(req);
  res.json({
    success: true,
    data: await service.listConnections(req.user!.userId, q.limit, q.cursor),
  });
};
export const getReceived: RequestHandler = async (req, res) => {
  const q = query(req);
  res.json({
    success: true,
    data: await service.listRequests(
      req.user!.userId,
      "received",
      q.limit,
      q.cursor,
    ),
  });
};
export const getSent: RequestHandler = async (req, res) => {
  const q = query(req);
  res.json({
    success: true,
    data: await service.listRequests(
      req.user!.userId,
      "sent",
      q.limit,
      q.cursor,
    ),
  });
};
export const getStatus: RequestHandler = async (req, res) =>
  res.json({
    success: true,
    data: await service.connectionStatus(req.user!.userId, params(req).userId!),
  });
export const getConnectionCount: RequestHandler = async (req, res) =>
  res.json({
    success: true,
    data: await service.connectionCount(req.user!.userId),
  });
export const follow: RequestHandler = async (req, res) =>
  res
    .status(200)
    .json({
      success: true,
      data: await service.followUser(req.user!.userId, params(req).userId!),
    });
export const unfollow: RequestHandler = async (req, res) =>
  res.json({
    success: true,
    data: await service.unfollowUser(req.user!.userId, params(req).userId!),
  });
export const getFollowStatus: RequestHandler = async (req, res) =>
  res.json({
    success: true,
    data: await service.followStatus(req.user!.userId, params(req).userId!),
  });
export const getFollowers: RequestHandler = async (req, res) => {
  const q = query(req);
  res.json({
    success: true,
    data: await service.followList(
      params(req).userId!,
      "followers",
      q.limit,
      q.cursor,
    ),
  });
};
export const getFollowing: RequestHandler = async (req, res) => {
  const q = query(req);
  res.json({
    success: true,
    data: await service.followList(
      params(req).userId!,
      "following",
      q.limit,
      q.cursor,
    ),
  });
};
