// Generates a realistic local demo portfolio for visual review.
// Usage: node scripts/demo-seed.ts > /tmp/demo.json, then store it as sessionStorage['portfolio-demo'].
import { createDemoPortfolio } from '#lib/domain/demo.ts';

process.stdout.write(JSON.stringify({ state: createDemoPortfolio(), version: 1 }));
