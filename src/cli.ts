#!/usr/bin/env node
import { main } from './init.ts';

const [command] = process.argv.slice(2);
if (command === 'init') {
    await main();
} else {
    console.log('Uso: vext init   — crea la estructura base de un proyecto Ext JS en el directorio actual');
    process.exit(command ? 1 : 0);
}
