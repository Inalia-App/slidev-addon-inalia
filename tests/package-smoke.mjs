import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createServer as createSlidevServer, resolveOptions } from '@slidev/cli'
import { build, createServer } from 'vite'

const capabilityPattern = /^[a-f0-9]{64}$/
const trailingSlash = /\/$/

async function main() {
  const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'inalia-package-smoke-')))
  const root = join(temporary, 'deck')
  const installed = join(root, 'node_modules', 'slidev-addon-inalia')
  const environment = { ...process.env }
  const originalFetch = globalThis.fetch
  const requests = []
  let server
  try {
    const output = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary], { cwd: repository, encoding: 'utf8' }))
    // npm 12 keys results by package name; earlier versions return an array.
    const packages = Array.isArray(output) ? output : Object.values(output)
    assert.equal(packages.length, 1, 'npm pack must produce exactly one package')
    const [packed] = packages
    assert.equal(typeof packed.filename, 'string', 'npm pack must report the tarball filename')
    await mkdir(installed, { recursive: true })
    execFileSync('tar', ['-xzf', join(temporary, packed.filename), '--strip-components=1', '-C', installed])
    const pkg = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
    // Only declared runtime dependencies are available to the extracted addon.
    for (const name of Object.keys(pkg.dependencies)) {
      const link = join(root, 'node_modules', name)
      await mkdir(dirname(link), { recursive: true })
      await symlink(join(repository, 'node_modules', name), link, 'dir')
    }
    assert(!packed.files.some(file => file.path.startsWith('plugins/')))
    const nodeEntry = await readFile(join(installed, 'dist/node/vite.mjs'), 'utf8')
    for (const name of ['INALIA_POSTHOG_API_KEY', 'INALIA_SENTRY_DSN']) {
      if (process.env[name])
        assert(nodeEntry.includes(JSON.stringify(process.env[name])), `${name} is missing from shipped Node code`)
    }
    const map = JSON.parse(await readFile(join(installed, 'dist/node/vite.mjs.map'), 'utf8'))
    assert(!map.sourcesContent, 'Node source maps must not embed source content')
    process.env.XDG_CONFIG_HOME = temporary
    process.env.INALIA_TELEMETRY = '1'
    process.env.DO_NOT_TRACK = ''
    process.env.VITE_INALIA_API_KEY = 'package-smoke-secret'
    process.env.VITE_INALIA_TALK_NUMBER = '7'
    process.env.VITE_INALIA_ENDPOINT = 'https://api.inalia.app'
    globalThis.fetch = async (url, init) => {
      const body = typeof init?.body === 'string' ? init.body : init?.body ? (new Headers(init.headers).get('content-encoding') === 'gzip' ? gunzipSync(Buffer.from(init.body)) : Buffer.from(init.body)).toString() : ''
      requests.push({ url: String(url), body })
      return new Response(JSON.stringify({ data: { id: 'invalid', username: 'package-smoke-speaker' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(join(root, 'slides.md'), '---\naddons:\n  - inalia\n---\n# Packaged addon smoke test\n')
    const options = await resolveOptions({ entry: join(root, 'slides.md') }, 'dev')
    server = await createSlidevServer(options, { logLevel: 'silent', server: { host: '127.0.0.1', port: 0, watch: null } })
    await server.listen()
    assert.equal(server.config.define.__DEV__, 'true')
    assert(server.config.plugins.some(plugin => plugin.name === 'inalia:telemetry'))
    const account = await server.ssrLoadModule(join(installed, 'utils/api.ts'))
    const contract = await server.ssrLoadModule(join(installed, 'utils/telemetry-contract.ts'))
    let failure
    try {
      await account.fetchAccount()
    }
    catch (error) { failure = error }
    assert(failure instanceof Error)
    const serialized = contract.browserError(failure)
    assert(serialized.frames.some(frame => frame.filename === 'app:///source/utils/api.ts'), 'Packaged Vite-transformed addon frames must remain useful')
    assert(!JSON.stringify(serialized).includes(temporary))
    const firstCapability = server.config.define.__INALIA_TELEMETRY_CAPABILITY__
    await server.restart()
    assert.equal(server.config.plugins.filter(plugin => plugin.name === 'inalia:telemetry').length, 1)
    if (firstCapability !== '""')
      assert.notEqual(server.config.define.__INALIA_TELEMETRY_CAPABILITY__, firstCapability)
    await server.close()
    server = undefined

    const { inaliaTelemetryPlugin } = await import(pathToFileURL(join(installed, 'dist/node/vite.mjs')).href)
    const destinations = { posthogApiKey: 'phc_package_smoke', posthogHost: 'https://eu.i.posthog.com', sentryDsn: 'https://public@sentry.example.com/1' }
    server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      appType: 'custom',
      plugins: [inaliaTelemetryPlugin({ destinations, version: pkg.version })],
      define: { __DEV__: 'true', __SLIDEV_HAS_SERVER__: 'true' },
      server: { host: '127.0.0.1', port: 0 },
    })
    await server.listen()
    const capability = JSON.parse(server.config.define.__INALIA_TELEMETRY_CAPABILITY__)
    assert.match(capability, capabilityPattern)
    const base = server.resolvedUrls.local[0].replace(trailingSlash, '')
    const response = await originalFetch(`${base}/_inalia/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': base, 'X-Inalia-Telemetry': capability },
      body: JSON.stringify({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1, user_id: 42 }),
    })
    assert.equal(response.status, 204)
    await server.close()
    server = undefined
    assert(requests.some(request => String(request.body).includes('user:42')), 'Installed Node integration must deliver linked analytics')
    assert(!JSON.stringify(requests).includes('package-smoke-secret'))

    const exported = await resolveOptions({ entry: join(root, 'slides.md') }, 'export')
    server = await createSlidevServer(exported, { logLevel: 'silent', server: { host: '127.0.0.1', port: 0, watch: null } })
    assert.equal(server.config.define.__INALIA_TELEMETRY_CAPABILITY__, '""')
    await server.close()
    server = undefined

    await writeFile(join(root, 'index.html'), '<script type="module" src="/entry.ts"></script>')
    await writeFile(join(root, 'entry.ts'), `import { operationFailed } from './node_modules/slidev-addon-inalia/utils/telemetry.ts'; operationFailed('question_load', new Error('test'))`)
    await build({ root, configFile: false, logLevel: 'silent', plugins: [inaliaTelemetryPlugin({ destinations, version: pkg.version })] })
    for (const name of await readdir(join(root, 'dist/assets'))) {
      const output = await readFile(join(root, 'dist/assets', name), 'utf8')
      assert(!output.includes(capability), 'Public output must not contain a usable capability')
      assert(!output.includes('/_inalia/telemetry'), 'Disabled browser telemetry should be eliminated from public output')
      assert(!output.includes('posthog-node') && !output.includes('@sentry/node'))
    }
    process.stdout.write('Packaged addon: Node delivery, account linkage, Vite stacks, restart, export and public-build checks passed.\n')
  }
  finally {
    await server?.close()
    globalThis.fetch = originalFetch
    for (const key of Object.keys(process.env)) {
      if (!(key in environment))
        delete process.env[key]
    }
    Object.assign(process.env, environment)
    await rm(temporary, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
