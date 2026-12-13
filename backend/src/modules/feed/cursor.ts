import { Types } from "mongoose";
import { AppError } from "../../utils/AppError.js";

export const encodeCursor = (post: {
  created_at: Date;
  _id: Types.ObjectId;
}) => {
  return Buffer.from(
    `${post.created_at.toISOString()}|${post._id}`
  ).toString("base64url");
};

export const decodeCursor = (cursor: string) => {
  const [iso, id] = Buffer.from(cursor, "base64url")
    .toString()
    .split("|");

  const date = new Date(iso ?? "");

  if (
    Number.isNaN(date.getTime()) ||
    !id ||
    !Types.ObjectId.isValid(id)
  ) {
    throw new AppError("Invalid cursor", 400);
  }

  return {
    date,
    id: new Types.ObjectId(id),
  };
};
