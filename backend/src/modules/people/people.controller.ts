import type { RequestHandler } from "express";
import { searchPeople } from "./people.service.js";
import type { PeopleSearchQuery } from "./people.validation.js";

export const searchPeopleController: RequestHandler = async (req, res) => {
  const query = req.validated!.query as PeopleSearchQuery;
  const data = await searchPeople(req.user!.userId, query);
  res.status(200).json({ success: true, data });
};
