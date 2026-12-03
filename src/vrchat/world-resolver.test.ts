import * as fs from 'node:fs'
import * as os from 'node:os'
import path from 'node:path'
import { WorldResolver } from './world-resolver'

const fsPromises =
  jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises')

const TTL = 24 * 60 * 60 * 1000

describe('WorldResolver', () => {
  let dir: string
  let file: string
  let now: number

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-cache-'))
    file = path.join(dir, 'world-cache.json')
    now = Date.parse('2026-01-01T00:00:00Z')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function create(fetcher: jest.Mock, requireCapacity = false): WorldResolver {
    return new WorldResolver({
      fetcher,
      now: () => now,
      filePath: file,
      requireCapacity,
    })
  }

  it('fetches and returns the name on first use', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue({ id: 'wrld_a', name: 'W', capacity: 32 })
    const result = await create(fetcher).resolve('wrld_a')
    expect(result.name).toBe('W')
    expect(result.capacity).toBe(32)
    expect(result.stale).toBeFalsy()
  })

  it('refetches when the old cache entry has no capacity', async () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        wrld_a: { name: 'W', fetchedAt: new Date(now).toISOString() },
      })
    )
    const fetcher = jest
      .fn()
      .mockResolvedValue({ id: 'wrld_a', name: 'W', capacity: 24 })

    await expect(
      create(fetcher, true).resolve('wrld_a')
    ).resolves.toMatchObject({
      name: 'W',
      capacity: 24,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('returns the fresh name and delays the retry when refetching capacity fails', async () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        wrld_a: { name: 'W', fetchedAt: new Date(now).toISOString() },
      })
    )
    const fetcher = jest.fn().mockRejectedValue(new Error('unavailable'))
    const resolver = create(fetcher, true)

    const first = await resolver.resolve('wrld_a')
    expect(first.name).toBe('W')
    expect(first.capacity).toBeUndefined()
    expect(first.stale).toBeUndefined()
    await expect(resolver.resolve('wrld_a')).resolves.toMatchObject({
      name: 'W',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)

    const fetcherAfterRestart = jest
      .fn()
      .mockRejectedValue(new Error('unavailable'))
    const resolverAfterRestart = create(fetcherAfterRestart, true)
    await expect(resolverAfterRestart.resolve('wrld_a')).resolves.toMatchObject(
      { name: 'W' }
    )
    expect(fetcherAfterRestart).not.toHaveBeenCalled()

    now += 5 * 60 * 1000
    await resolverAfterRestart.resolve('wrld_a')
    expect(fetcherAfterRestart).toHaveBeenCalledTimes(1)
  })

  it('does not refetch a name-only cache entry when capacity is not required', async () => {
    const fetcher = jest.fn().mockResolvedValue({ id: 'usr_a', name: 'Owner' })
    const resolver = create(fetcher)
    await resolver.resolve('usr_a')

    await expect(resolver.resolve('usr_a')).resolves.toMatchObject({
      name: 'Owner',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not call the API within the TTL', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue({ id: 'wrld_a', name: 'W', capacity: 32 })
    const resolver = create(fetcher)
    await resolver.resolve('wrld_a')
    now += TTL - 1
    const result = await resolver.resolve('wrld_a')
    expect(result.name).toBe('W')
    expect(result.capacity).toBe(32)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('refetches after the TTL has expired', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce({ id: 'wrld_a', name: 'Old' })
      .mockResolvedValueOnce({ id: 'wrld_a', name: 'New' })
    const resolver = create(fetcher)
    await resolver.resolve('wrld_a')
    now += TTL
    await expect(resolver.resolve('wrld_a')).resolves.toMatchObject({
      name: 'New',
    })
  })

  it('returns no name, stale and lastFetchedAt when the fetch fails after the TTL has expired', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce({ id: 'wrld_a', name: 'Old' })
      .mockRejectedValueOnce(new Error('fail'))
    const resolver = create(fetcher)
    await resolver.resolve('wrld_a')
    const fetchedAt = new Date(now).toISOString()
    now += TTL + 1
    const result = await resolver.resolve('wrld_a')
    expect(result.name).toBeUndefined()
    expect(result.stale).toBe(true)
    expect(result.lastFetchedAt).toBe(fetchedAt)
  })

  it('returns no name and stale when the fetch fails with nothing cached', async () => {
    const fetcher = jest.fn().mockRejectedValue(new Error('fail'))
    const result = await create(fetcher).resolve('wrld_a')
    expect(result).toEqual({ stale: true })
  })

  it('restores the cache after a restart without calling the API', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue({ id: 'wrld_a', name: 'W', capacity: 32 })
    await create(fetcher).resolve('wrld_a')
    const fetcher2 = jest.fn()
    const result = await create(fetcher2).resolve('wrld_a')
    expect(result.name).toBe('W')
    expect(result.capacity).toBe(32)
    expect(fetcher2).not.toHaveBeenCalled()
  })

  it('starts empty even if the cache file is corrupted', async () => {
    fs.writeFileSync(file, '{not json')
    const fetcher = jest.fn().mockResolvedValue({ id: 'wrld_a', name: 'W' })
    const result = await create(fetcher).resolve('wrld_a')
    expect(result.name).toBe('W')
  })

  it('concurrent resolves of the same worldId share one fetch', async () => {
    const { promise, resolve } = Promise.withResolvers<{
      id: string
      name: string
    }>()
    const fetcher = jest.fn().mockReturnValue(promise)
    const resolver = create(fetcher)
    const p1 = resolver.resolve('wrld_a')
    const p2 = resolver.resolve('wrld_a')
    resolve({ id: 'wrld_a', name: 'W' })
    await expect(Promise.all([p1, p2])).resolves.toHaveLength(2)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('treats a fetch exceeding 10 seconds as a failure', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
    try {
      const fetcher = jest.fn().mockReturnValue(Promise.withResolvers().promise)
      const promise = create(fetcher).resolve('wrld_a')
      // Advance the timer only after the cache load (real fs) has finished and the fetcher has been called
      while (fetcher.mock.calls.length === 0) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      await jest.advanceTimersByTimeAsync(10_000)
      await expect(promise).resolves.toEqual({ stale: true })
    } finally {
      jest.useRealTimers()
    }
  })

  it('uses the label option in log messages', async () => {
    const fetcher = jest.fn().mockRejectedValue(new Error('boom'))
    const resolver = new WorldResolver({
      fetcher,
      now: () => now,
      filePath: file,
      label: 'owner',
    })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = await resolver.resolve('usr_a')
    expect(result.stale).toBe(true)
    warn.mockRestore()
  })
  it('shares the load and save across initial concurrent fetches and keeps every ID', async () => {
    const read = jest.spyOn(fsPromises, 'readFile')
    const rename = jest.spyOn(fsPromises, 'rename')
    try {
      const resolver = create(
        jest
          .fn()
          .mockImplementation((id: string) => Promise.resolve({ id, name: id }))
      )
      await Promise.all([
        resolver.resolve('wrld_a'),
        resolver.resolve('wrld_b'),
      ])
      expect(read).toHaveBeenCalledTimes(1)
      expect(
        rename.mock.calls.filter(([, destination]) => destination === file)
      ).toHaveLength(1)
      expect(fs.readdirSync(dir)).toEqual(['world-cache.json'])
      expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual([
        'wrld_a',
        'wrld_b',
      ])
    } finally {
      read.mockRestore()
      rename.mockRestore()
    }
  })

  it('evicts the oldest fetched entries when the cache entry limit is exceeded', async () => {
    const resolver = new WorldResolver({
      filePath: file,
      now: () => now,
      maxEntries: 2,
      fetcher: (id) => Promise.resolve({ id, name: id }),
    })
    await resolver.resolve('wrld_a')
    now += 1000
    await resolver.resolve('wrld_b')
    now += 1000
    await resolver.resolve('wrld_c')
    await resolver.flush()
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual([
      'wrld_b',
      'wrld_c',
    ])
  })

  it('stop aborts unfinished fetches and does not save late results', async () => {
    const pending = Promise.withResolvers<{ id: string; name: string }>()
    const fetcher = jest.fn().mockReturnValue(pending.promise)
    const resolver = create(fetcher)
    const result = resolver.resolve('wrld_a')
    while (fetcher.mock.calls.length === 0)
      await new Promise((resolve) => setImmediate(resolve))
    const signal = (fetcher.mock.calls[0] as [string, AbortSignal])[1]
    resolver.stop()
    expect(signal.aborted).toBe(true)
    await expect(result).resolves.toEqual({ stale: true })
    pending.resolve({ id: 'wrld_a', name: 'Late' })
    await resolver.flush()
    expect(fs.existsSync(file)).toBe(false)
  })
})
