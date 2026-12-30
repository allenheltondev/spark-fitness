import { readTools } from './reads';
import type { Tool } from './tool';
import { writeTools } from './writes';

export const TOOLS: readonly Tool[] = [...readTools, ...writeTools];
