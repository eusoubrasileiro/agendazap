import winston from "winston";

const baseFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.splat(),
  winston.format.prettyPrint()
);

const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.printf(({ level, message, timestamp, ...meta }) => {
    const metaString = Object.keys(meta).length
      ? `\n${JSON.stringify(meta, null, 2)}`
      : "";
    return `${timestamp} ${level}: ${message}${metaString}`;
  })
);

// Minimal logging (errors only) - inspired on N8N codebase
export const logger = winston.createLogger({
  level: "info",
  format: baseFormat,
  transports: [
    new winston.transports.Console({
      format: consoleFormat,
    }),
    new winston.transports.File({
      filename: process.env.LOG_PATH ?? "agent-error.log",
      maxsize: 5 * 1024 * 1024, // 5MB per file
      maxFiles: 5,               // Keep up to 5 rotated files
      tailable: true,            // Rotate by appending .1, .2, etc.
      format: baseFormat,
    }),
  ],
});
