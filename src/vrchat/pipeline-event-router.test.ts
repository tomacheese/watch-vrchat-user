import { EventEmitter } from 'node:events'
import { PipelineEventRouter } from './pipeline-event-router'
import { UserStateCoordinator } from '../state/user-state-coordinator'
import { UserStateRepository } from '../state/user-state-repository'
import * as fs from 'node:fs'
import * as os from 'node:os'
import path from 'node:path'
import type { PipelineEventEmitterLike } from './pipeline-event-router'
import type { ConfigSnapshot } from '../config/config-snapshot'

interface MockLogger {
  info: jest.Mock
  warn: jest.Mock
  error: jest.Mock
  debug: jest.Mock
}

// Per-component recorders, so OWNER-LOCATION lines can be asserted separately.
// The map lives inside the factory because jest.mock is hoisted above imports.
jest.mock('@book000/node-utils', () => {
  const loggers = new Map<string, unknown>()
  return {
    __loggers: loggers,
    Logger: {
      configure: (name: string) => {
        const entry = {
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
          debug: jest.fn(),
        }
        loggers.set(name, entry)
        return entry
      },
    },
  }
})

const mockLoggers = jest.requireMock<{ __loggers: Map<string, MockLogger> }>(
  '@book000/node-utils'
).__loggers

const snapshot: ConfigSnapshot = {
  destinations: {},
  rules: [],
  loadedAt: '2026-01-01T00:00:00.000Z',
}

function tempFilePath(): string {
  return path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'router-')),
    'friend-states.json'
  )
}

// The VRChat SDK's pipeline has a Node-style EventEmitter API, so the fake
// follows it (an EventTarget does not match the on()/emit() shape).
function fakePipeline(): PipelineEventEmitterLike & EventEmitter {
  // eslint-disable-next-line unicorn/prefer-event-target
  return new EventEmitter()
}

describe('PipelineEventRouter', () => {
  it('enqueues a friend-location for the user to the coordinator', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-location', {
      userId: 'usr_1',
      user: { id: 'usr_1', displayName: 'Alice' },
      location: 'wrld_a',
    })

    expect(enqueueSpy).toHaveBeenCalledWith('usr_1', 'Alice', {
      type: 'location',
      location: 'wrld_a',
    })
  })

  it('handles events of all users (no targetUserIds filter)', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-online', {
      userId: 'usr_2',
      user: { id: 'usr_2', displayName: 'Bob' },
    })

    expect(enqueueSpy).toHaveBeenCalledWith('usr_2', 'Bob', { type: 'online' })
  })

  it('puts a usable friend-online location on the online observation', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    const user = { id: 'usr_1', displayName: 'Alice' }
    pipeline.emit('friend-online', {
      userId: 'usr_1',
      user,
      location: 'wrld_a:1',
    })
    pipeline.emit('friend-online', {
      userId: 'usr_1',
      user,
      location: 'offline',
    })
    pipeline.emit('friend-online', {
      userId: 'usr_1',
      user,
      location: 'traveling:traveling',
    })
    pipeline.emit('friend-online', { userId: 'usr_1', user, location: 42 })

    expect(enqueueSpy.mock.calls.map((call) => call[2])).toEqual([
      { type: 'online', location: 'wrld_a:1' },
      { type: 'online' },
      { type: 'online' },
      { type: 'online' },
    ])
  })

  it('enqueues friend-add / friend-delete as observations', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-add', {
      userId: 'usr_3',
      user: { id: 'usr_3', displayName: 'Carol' },
    })
    pipeline.emit('friend-delete', { userId: 'usr_3' })

    expect(enqueueSpy).toHaveBeenNthCalledWith(1, 'usr_3', 'Carol', {
      type: 'friend-add',
    })
    expect(enqueueSpy).toHaveBeenNthCalledWith(2, 'usr_3', 'usr_3', {
      type: 'friend-delete',
    })
  })

  it('ignores invalid friend-add / friend-delete payloads', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-add', { userId: 'usr_3' })
    pipeline.emit('friend-add', null)
    pipeline.emit('friend-delete', {})
    pipeline.emit('friend-delete', 'usr_3')

    expect(enqueueSpy).not.toHaveBeenCalled()
  })

  it('enqueues the friend-update status as a profile observation', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-update', {
      userId: 'usr_4',
      user: {
        id: 'usr_4',
        displayName: 'Dave',
        status: 'busy',
        statusDescription: '作業中',
      },
    })
    // Updates without status (bio / avatar etc.) and invalid payloads are ignored
    pipeline.emit('friend-update', {
      userId: 'usr_4',
      user: { id: 'usr_4', displayName: 'Dave' },
    })
    pipeline.emit('friend-update', null)

    expect(enqueueSpy).toHaveBeenCalledTimes(1)
    expect(enqueueSpy).toHaveBeenCalledWith('usr_4', 'Dave', {
      type: 'profile',
      profile: { status: 'busy', statusDescription: '作業中' },
    })
  })

  it('extracts the status from the user of friend-online / friend-location', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)
    const user = {
      id: 'usr_5',
      displayName: 'Eve',
      status: 'ask me',
      statusDescription: 'hi',
    }
    const profile = { status: 'ask me', statusDescription: 'hi' }

    pipeline.emit('friend-online', { userId: 'usr_5', user })
    pipeline.emit('friend-location', {
      userId: 'usr_5',
      user,
      location: 'wrld_a:1',
    })

    expect(enqueueSpy).toHaveBeenNthCalledWith(1, 'usr_5', 'Eve', {
      type: 'online',
      profile,
    })
    expect(enqueueSpy).toHaveBeenNthCalledWith(2, 'usr_5', 'Eve', {
      type: 'location',
      location: 'wrld_a:1',
      profile,
    })
  })

  it('does not duplicate listeners when attach is called again', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)
    router.attach(pipeline)

    pipeline.emit('friend-delete', { userId: 'usr_3' })

    expect(enqueueSpy).toHaveBeenCalledTimes(1)
  })

  it('ignores invalid payloads without enqueueing', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-online', { unexpected: true })

    expect(enqueueSpy).not.toHaveBeenCalled()
  })

  it('enqueues friend-offline with the fallback displayName', () => {
    const repository = new UserStateRepository(tempFilePath())
    repository.load()
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueueSpy = jest.spyOn(coordinator, 'enqueue')
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)

    pipeline.emit('friend-offline', { userId: 'usr_1' })

    expect(enqueueSpy).toHaveBeenCalledWith('usr_1', 'usr_1', {
      type: 'offline',
    })
  })
})

describe('router lifecycle', () => {
  it("detach removes its own listeners and keeps other users' listeners", () => {
    const repository = new UserStateRepository(tempFilePath())
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueue = jest
      .spyOn(coordinator, 'enqueue')
      .mockImplementation(() => undefined)
    const pipeline = fakePipeline()
    const otherListener = jest.fn()
    pipeline.on('friend-delete', otherListener)
    const router = new PipelineEventRouter(coordinator)
    router.attach(pipeline)
    router.attach(pipeline)
    router.detach()
    pipeline.emit('friend-delete', { userId: 'usr_1' })
    expect(enqueue).not.toHaveBeenCalled()
    expect(otherListener).toHaveBeenCalledTimes(1)
  })

  it('attaching to another pipeline removes the listeners of the old pipeline', () => {
    const repository = new UserStateRepository(tempFilePath())
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueue = jest
      .spyOn(coordinator, 'enqueue')
      .mockImplementation(() => undefined)
    const first = fakePipeline()
    const second = fakePipeline()
    const router = new PipelineEventRouter(coordinator)
    router.attach(first)
    router.attach(second)
    first.emit('friend-delete', { userId: 'usr_1' })
    second.emit('friend-delete', { userId: 'usr_2' })
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue).toHaveBeenCalledWith('usr_2', 'usr_2', {
      type: 'friend-delete',
    })
    router.detach()
  })
})

describe('PipelineEventRouter owner location (user-location)', () => {
  const NONCE_LOCATION = 'wrld_x:12345~private(usr_o)~nonce(abc)'

  function setup() {
    const repository = new UserStateRepository(tempFilePath())
    const coordinator = new UserStateCoordinator(
      repository,
      () => Promise.resolve(),
      () => snapshot
    )
    const enqueue = jest
      .spyOn(coordinator, 'enqueue')
      .mockImplementation(() => undefined)
    const router = new PipelineEventRouter(coordinator)
    const pipeline = fakePipeline()
    router.attach(pipeline)
    const owner = mockLoggers.get('OWNER-LOCATION')
    const routerLog = mockLoggers.get('PIPELINE-EVENT-ROUTER')
    if (!owner || !routerLog) throw new Error('loggers not configured')
    owner.info.mockClear()
    routerLog.error.mockClear()
    return { router, pipeline, enqueue, owner, routerLog }
  }

  const event = (location: string, displayName?: string) => ({
    userId: 'usr_o',
    location,
    user: displayName === undefined ? undefined : { id: 'usr_o', displayName },
  })

  it('logs the first location with none as previous and never enqueues', () => {
    const { pipeline, enqueue, owner } = setup()
    pipeline.emit('user-location', event('wrld_x:1', 'Owner'))
    expect(owner.info).toHaveBeenCalledTimes(1)
    expect(owner.info).toHaveBeenCalledWith(
      'Owner location changed: user=usr_o (Owner) none -> wrld_x:public'
    )
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('suppresses an unchanged location and logs transitions', () => {
    const { pipeline, owner } = setup()
    pipeline.emit('user-location', event('wrld_x:1', 'Owner'))
    pipeline.emit('user-location', event('wrld_x:1', 'Owner'))
    pipeline.emit('user-location', event('private', 'Owner'))
    expect(owner.info).toHaveBeenCalledTimes(2)
    expect(owner.info).toHaveBeenLastCalledWith(
      'Owner location changed: user=usr_o (Owner) wrld_x:public -> private'
    )
  })

  it('skips traveling without changing the previous value', () => {
    const { pipeline, owner } = setup()
    pipeline.emit('user-location', event('wrld_x:1', 'Owner'))
    pipeline.emit('user-location', event('traveling:traveling', 'Owner'))
    pipeline.emit('user-location', event('private', 'Owner'))
    expect(owner.info).toHaveBeenCalledTimes(2)
    expect(owner.info).toHaveBeenLastCalledWith(
      'Owner location changed: user=usr_o (Owner) wrld_x:public -> private'
    )
  })

  it('never logs the raw location, instance name or nonce', () => {
    const { pipeline, owner } = setup()
    pipeline.emit('user-location', event(NONCE_LOCATION, 'Owner'))
    expect(owner.info).toHaveBeenCalledWith(
      'Owner location changed: user=usr_o (Owner) none -> wrld_x:invite'
    )
    expect(owner.info).toHaveBeenCalledTimes(1)
  })

  it('logs an error for an invalid payload without throwing', () => {
    const { pipeline, owner, routerLog, enqueue } = setup()
    expect(() => pipeline.emit('user-location', { userId: 1 })).not.toThrow()
    expect(() => pipeline.emit('user-location', null)).not.toThrow()
    expect(routerLog.error).toHaveBeenCalledWith(
      'Invalid user-location event data'
    )
    expect(owner.info).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('falls back to the user ID when displayName is missing', () => {
    const { pipeline, owner } = setup()
    pipeline.emit('user-location', event('wrld_x:1'))
    expect(owner.info).toHaveBeenCalledWith(
      'Owner location changed: user=usr_o (usr_o) none -> wrld_x:public'
    )
  })

  it('removes the listener on detach and keeps the last value across reattach', () => {
    const { router, pipeline, owner } = setup()
    pipeline.emit('user-location', event('wrld_x:1', 'Owner'))
    router.detach()
    expect(pipeline.listenerCount('user-location')).toBe(0)
    const next = fakePipeline()
    router.attach(next)
    next.emit('user-location', event('wrld_x:1', 'Owner'))
    expect(owner.info).toHaveBeenCalledTimes(1)
    router.detach()
  })
})
