'use strict';
// The part of @nestjs/bullmq that PMIS uses, on the in-process queue from the bullmq stand-in.
const { Module, Inject } = require('@nestjs/common');
const { DiscoveryModule, DiscoveryService } = require('@nestjs/core');
const { getQueue } = require('bullmq');

const PROCESSOR = 'pmis:desktop:processor';
const getQueueToken = (name) => `BullQueue_${name}`;
const InjectQueue = (name) => Inject(getQueueToken(name));
const Processor = (name, options = {}) => (target) => { Reflect.defineMetadata(PROCESSOR, { name, options }, target); };
class WorkerHost {}

/** Connects every @Processor provider to its queue once the application has started. */
class QueueExplorer {
  constructor(discovery) { this.discovery = discovery; }
  onApplicationBootstrap() {
    for (const { instance } of this.discovery.getProviders()) {
      const meta = instance?.constructor && Reflect.getMetadata(PROCESSOR, instance.constructor);
      if (meta) getQueue(meta.name).process((job) => instance.process(job), meta.options.concurrency ?? 1);
    }
  }
}
Inject(DiscoveryService)(QueueExplorer, undefined, 0);

class BullModule {
  static forRootAsync() {
    return { module: BullModule, global: true, imports: [DiscoveryModule], providers: [QueueExplorer] };
  }
  static registerQueue(...queues) {
    const providers = queues.map(({ name }) => ({ provide: getQueueToken(name), useFactory: () => getQueue(name) }));
    return { module: BullModule, providers, exports: providers };
  }
}
Module({})(BullModule);

module.exports = { BullModule, InjectQueue, Processor, WorkerHost, getQueueToken };
