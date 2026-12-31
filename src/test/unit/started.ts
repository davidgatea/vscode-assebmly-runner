import { basename } from 'node:path';

// Runs inside a copy of Node.js, which stands for the program in the test of the terminal.
console.log(`started ${process.pid}\nin ${basename(process.cwd())}`);
process.exit();
