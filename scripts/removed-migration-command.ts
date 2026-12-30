#!/usr/bin/env node
// Answers `git-warp-v18-to-v19`, `npm run migrate:v18-to-v19` and `npm run upgrade`, whose tools v21 removed (#1674).
import process from 'node:process';
import { OLDER_REPOSITORY_MIGRATION } from '../src/domain/utils/olderRepositoryMigration.ts';

process.stderr.write(`v21 removed the v16-to-v17 and v18-to-v19 migration tools. ${OLDER_REPOSITORY_MIGRATION} See docs/migrations/v21/README.md.\n`);
process.exitCode = 1;
