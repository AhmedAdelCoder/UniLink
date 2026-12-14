
import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { errorMiddleware } from "./middlewares/errorMiddleware.js";
import authRoutes from "./modules/auth/auth.route.js";
import feedRoutes from "./modules/feed/feed.route.js";
import jobRouter from "./modules/job/job.route.js";
import applicationRouter from "./modules/application/application.route.js";
import jobApplicationRouter from "./modules/application/job-application.route.js";
import chatRoutes from "./modules/chat/routes/chat.routes.js";
import profileRouter from "./modules/profile/profile.route.js";
import connectionsRouter from "./modules/connections/connections.route.js";
import peopleRouter from "./modules/people/people.route.js";

const app = express();

// Security
app.use(helmet());

// CORS
app.use(cors());

// Parse JSON requests
app.use(express.json());

// Request logger
app.use(morgan("dev"));

// Health Check
app.get("/api/v1/health", (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    message: "UniLink Backend is running",
  });
});

// Routes
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/feed", feedRoutes);

// Job Routes
app.use("/api/v1/jobs", jobRouter);
app.use("/api/v1/jobs/:jobId/applications", jobApplicationRouter);
app.use("/api/v1/applications", applicationRouter);

// Chat Routes
app.use("/api/v1/chat", chatRoutes);

// Profile Routs
app.use("/api/v1/profile" , profileRouter);
app.use("/api/v1/people", peopleRouter);
app.use("/api/v1", connectionsRouter);

// 404 Handler
app.use((_req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

// Error Middleware
app.use(errorMiddleware);

export default app;
