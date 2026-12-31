import { readTools } from './reads';
import type { Tool } from './tool';
import { trendsTool } from './trends';
import { writeTools } from './writes';

export const TOOLS: readonly Tool[] = [...readTools, trendsTool, ...writeTools];
