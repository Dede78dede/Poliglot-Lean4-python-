import { z } from 'zod';
import {
  EXAMPLE_DIFFICULTIES,
  LEAN_GUIDED_STEPS,
  PYTHON_GUIDED_STEPS,
  FULL_GALLERY_EXAMPLES,
  type ExampleDifficulty,
  type CodeExample,
} from './example-catalog';

export {
  EXAMPLE_DIFFICULTIES,
  LEAN_GUIDED_STEPS,
  PYTHON_GUIDED_STEPS,
  FULL_GALLERY_EXAMPLES,
  type ExampleDifficulty,
  type CodeExample,
};

export const CodeExampleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1).max(100),
  language: z.enum(['python', 'lean4']),
  difficulty: z.enum(EXAMPLE_DIFFICULTIES),
  category: z.string().min(1),
  description: z.string().min(1).max(300),
  code: z.string().min(1),
  solution: z.string().optional(),
  expectedGoal: z.string().optional(),
  expectedOutput: z.string().optional(),
  objectives: z.array(z.string()).min(1).max(5),
  tags: z.array(z.string()).max(10),
});
