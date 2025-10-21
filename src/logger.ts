import winston from "winston";

// Minimal logging (errors only) - inspired on N8N codebase
export const logger = winston.createLogger({
  level: "error",
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: process.env.LOG_PATH ?? "agent-error.log",
      maxsize: 5 * 1024 * 1024, // 5MB per file
      maxFiles: 5,               // Keep up to 5 rotated files
      tailable: true,            // Rotate by appending .1, .2, etc.
    }),
  ],
});
