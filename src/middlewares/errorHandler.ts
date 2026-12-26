import { Request, Response, NextFunction } from 'express';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { ZodError } from 'zod';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  logger.error({ error: err.message, stack: err.stack, path: req.path }, 'Request error occurred');

  if (err instanceof ZodError) {
    res.status(400).json({
      success: false,
      message: 'Validation error',
      errors: err.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }

  const statusCode = err.status || err.statusCode || 500;
  const isProdInternalError = config.nodeEnv === 'production' && statusCode >= 500;
  const responseBody: Record<string, unknown> = {
    success: false,
    message: isProdInternalError ? 'Internal Server Error' : err.message || 'Internal Server Error',
  };
  if (!isProdInternalError && err.details && typeof err.details === 'object') {
    Object.assign(responseBody, err.details);
  }
  res.status(statusCode).json(responseBody);
}
