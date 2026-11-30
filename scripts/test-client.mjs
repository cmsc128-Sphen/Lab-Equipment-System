import { readdir } from 'node:fs/promises'

import { join } from 'node:path'

import { spawnSync } from 'node:child_process'

import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))

async function findTests(directory) {
    const entries = await readdir(directory, { withFileTypes: true })

    const files = []

    for (const entry of entries) {
        const path = join(directory, entry.name)

        if (entry.isDirectory()) {
            files.push(...await findTests(path))
        } else if (entry.name.endsWith('.test.js')) {
            files.push(path)
        }
    }

    return files.sort()
}

const tests = await findTests('client/src')

if (!tests.length) {
    throw new Error('No client tests found.')
}

const result = spawnSync(process.execPath, ['--test', ...tests], { stdio: 'inherit' })

if (result.error) {
    throw result.error
}

process.exitCode = result.status ?? 1
