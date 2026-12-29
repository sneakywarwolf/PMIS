'use strict';
// In-process stand-in for the BullMQ queue: jobs run in this process and are lost if it exits. PMIS already marks interrupted
// Site Map imports as failed at start-up, and a report left PENDING stops blocking its project after 10 minutes.
const { randomUUID } = require('crypto');

const queues = new Map();
// The desktop window warns before closing while jobs run; it reads this line from the API's output.
const reportBusy = () => process.stdout.write(`\nPMIS_BUSY ${[...queues.values()].reduce((n, q) => n + q.jobs.size, 0)}\n`);

class Queue {
  constructor(name) {
    this.name = name;
    this.jobs = new Map(); // waiting and active
    this.waiting = [];
    this.active = 0;
    this.handler = null;
    this.concurrency = 1;
  }
  async add(name, data, opts = {}) {
    const id = opts.jobId ?? randomUUID();
    if (this.jobs.has(id)) return this.jobs.get(id);
    const job = { id, name, data: structuredClone(data) };
    this.jobs.set(id, job);
    this.waiting.push(job);
    reportBusy();
    setImmediate(() => this.drain());
    return job;
  }
  async getJob(id) { return this.jobs.get(id); }
  async close() {}
  async obliterate() { this.waiting = []; this.jobs.clear(); }
  process(handler, concurrency = 1) {
    this.handler = handler;
    this.concurrency = concurrency;
    this.drain();
  }
  drain() {
    while (this.handler && this.active < this.concurrency && this.waiting.length) {
      const job = this.waiting.shift();
      this.active++;
      Promise.resolve()
        .then(() => this.handler(job))
        .catch((e) => console.error(`[queue ${this.name}] job ${job.id} failed:`, e))
        .finally(() => { this.active--; this.jobs.delete(job.id); reportBusy(); this.drain(); });
    }
  }
}

const getQueue = (name) => {
  if (!queues.has(name)) queues.set(name, new Queue(name));
  return queues.get(name);
};

module.exports = { Queue, getQueue, Job: class Job {} };
