import { Router } from "express";
import { prisma } from "../db.js";
import { notFound } from "../errors.js";
import { requireAuth } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import { createTaskSchema, updateTaskSchema } from "../schemas.js";

export const tasksRouter = Router();
tasksRouter.use(requireAuth);

function toTaskData(body: Record<string, unknown>) {
  const data: Record<string, unknown> = { ...body };
  if (typeof body.dueDate === "string") data.dueDate = new Date(body.dueDate);
  return data;
}

/** Finds a task only if it belongs to the caller; otherwise 404. */
async function findOwnTask(id: string, ownerId: string) {
  const task = await prisma.task.findFirst({ where: { id, ownerId } });
  if (!task) throw notFound("Task not found");
  return task;
}

tasksRouter.post("/", validateBody(createTaskSchema), async (req, res, next) => {
  try {
    const task = await prisma.task.create({
      data: { ...toTaskData(req.body), ownerId: req.userId! } as never,
    });
    return res.status(201).json({ task });
  } catch (err) {
    return next(err);
  }
});

tasksRouter.get("/", async (req, res, next) => {
  try {
    const status = req.query.status;
    const tasks = await prisma.task.findMany({
      where: {
        ownerId: req.userId!,
        ...(typeof status === "string" ? { status: status as never } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return res.json({ tasks });
  } catch (err) {
    return next(err);
  }
});

tasksRouter.get("/:id", async (req, res, next) => {
  try {
    const task = await findOwnTask(String(req.params.id), req.userId!);
    return res.json({ task });
  } catch (err) {
    return next(err);
  }
});

tasksRouter.patch("/:id", validateBody(updateTaskSchema), async (req, res, next) => {
  try {
    await findOwnTask(String(req.params.id), req.userId!);
    const task = await prisma.task.update({
      where: { id: String(req.params.id) },
      data: toTaskData(req.body) as never,
    });
    return res.json({ task });
  } catch (err) {
    return next(err);
  }
});

tasksRouter.delete("/:id", async (req, res, next) => {
  try {
    await findOwnTask(String(req.params.id), req.userId!);
    await prisma.task.delete({ where: { id: String(req.params.id) } });
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});
