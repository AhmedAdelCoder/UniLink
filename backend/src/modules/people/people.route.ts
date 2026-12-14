import { Router } from "express";
import { authMiddleware } from "../../middlewares/authmiddleware.js";
import { validate } from "../../middlewares/validation.js";
import { searchPeopleController } from "./people.controller.js";
import { peopleSearchQuery } from "./people.validation.js";

const peopleRouter = Router();

peopleRouter.use(authMiddleware());
peopleRouter.get("/search", validate(peopleSearchQuery, "query"), searchPeopleController);

export default peopleRouter;
