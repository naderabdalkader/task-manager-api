import type { NextFunction, Request, Response } from "express";
import type { ZodSchema } from "zod";
import { badRequest } from "../errors.js";

/** Validates req.body against a zod schema; replaces it with the parsed value. */
export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(
        badRequest("Validation failed", result.error.flatten().fieldErrors),
      );
    }
    req.body = result.data as Record<string, unknown>;
    return next();
  };
}
