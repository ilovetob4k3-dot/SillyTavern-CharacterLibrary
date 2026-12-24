// Stands in for the `cloudflare:workers` module so worker.js runs under node --test.
export class DurableObject {
    constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
