import { basename } from 'node:path';

// Runs inside a copy of Node.js, which stands for the program in the test of the terminal.
console.log(`started ${process.pid}`);
setTimeout(() => {
  console.log(`in ${basename(process.cwd())}`);
  process.exit();
}, 1000);
