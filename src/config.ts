import "dotenv/config";

function required(name: string, devFallback?: string): string {
  const value = process.env[name] ?? devFallback;
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. Copy .env.example to .env and set it.`,
    );
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  nodeEnv: process.env.NODE_ENV ?? "development",
  jwtSecret: required("JWT_SECRET", "dev-only-secret-change-me"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  webhookSecret: required("WEBHOOK_SECRET", "dev-webhook-secret"),
};
