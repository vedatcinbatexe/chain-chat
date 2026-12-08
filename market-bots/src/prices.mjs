// The simulated "fair" value of each asset in US dollars. Every second it takes a random step: a shared crypto
// factor (ETH and BTC move together), each asset's own noise, slowly changing trends, rare jumps, and a gentle pull
// back towards where it started so the market never wanders off over a long demo.

/** Per-second volatility (≈ 0.15 % per minute for ETH), trend strength, jump size. */
const PARAMS = {
  ETH: { vol: 0.0002, trend: 0.00004, jump: 0.004, beta: 0.8 },
  BTC: { vol: 0.00016, trend: 0.00003, jump: 0.003, beta: 0.85 },
  CHAT: { vol: 0.0004, trend: 0.00008, jump: 0.01, beta: 0.3 },
  TRY: { vol: 0.00004, trend: 0.000008, jump: 0.0015, beta: 0 },
};
const REVERSION = Math.LN2 / (6 * 3600); // half-life of six hours
const JUMP_RATE = 1 / 400; // per second, per asset
const NEW_TREND_RATE = 1 / 120; // a new trend about every two minutes

const gaussian = () => {
  let u = 0;
  while (u === 0) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
};

export class FairPrices {
  /** @param start one unit of each asset in US dollars */
  constructor(start) {
    this.usd = { ...start, USD: 1 };
    this.anchor = { ...this.usd };
    this.trend = Object.fromEntries(Object.keys(PARAMS).map((s) => [s, 0]));
    /** Recent values, to tell which way a pair has been moving. */
    this.history = [];
  }

  step(seconds = 1) {
    const common = gaussian();
    for (const [symbol, p] of Object.entries(PARAMS)) {
      if (Math.random() < NEW_TREND_RATE * seconds) this.trend[symbol] = gaussian() * p.trend;
      const own = Math.sqrt(1 - p.beta * p.beta) * gaussian();
      const shock = p.vol * Math.sqrt(seconds) * (p.beta * common + own);
      const jump = Math.random() < JUMP_RATE * seconds ? gaussian() * p.jump : 0;
      const pull = -REVERSION * Math.log(this.usd[symbol] / this.anchor[symbol]) * seconds;
      this.usd[symbol] *= Math.exp(this.trend[symbol] * seconds + shock + jump + pull);
    }
    this.history.push({ at: Date.now(), usd: { ...this.usd } });
    while (this.history.length > 600) this.history.shift();
  }

  /** Quote per one base. */
  price(base, quote) {
    return this.usd[base] / this.usd[quote];
  }

  /** How much the pair moved over the last `seconds`, as a share (0.002 = +0.2 %). */
  change(base, quote, seconds = 60) {
    const then = this.history.find((h) => h.at >= Date.now() - seconds * 1000);
    if (!then) return 0;
    return this.price(base, quote) / (then.usd[base] / then.usd[quote]) - 1;
  }
}
