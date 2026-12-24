export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface ExtractedPlanCandidate {
  planName: string;
  unitPriceMonthly: number | null;
  annualEquivalentMonthlyPrice?: number | null;
  currency: string;
  minSeats: number | null;
  monthlySupported: boolean | null;
  annualSupported: boolean | null;
  supportsGuests: boolean | null;
  quotes: {
    price?: string;
    billing?: string;
    guests?: string;
    minSeats?: string;
  };
}

export interface ModelExtractRequest {
  sourceId: string;
  visibleText: string;
  goal: string;
  signal?: AbortSignal;
}

export interface ModelExtractResponse {
  modelId: string;
  candidate: ExtractedPlanCandidate;
  usage: ModelUsage;
}

export interface ModelAdapter {
  readonly modelId: string;
  extractPlanFacts(req: ModelExtractRequest): Promise<ModelExtractResponse>;
}

/**
 * Deterministic offline model adapter for regression tests and local vertical slice.
 * Parses structured Chinese/English benchmark pricing fixtures without network calls.
 */
export class FixtureModelAdapter implements ModelAdapter {
  readonly modelId = 'fixture-deterministic-v1';
  public callCount = 0;
  private readonly customHandlers = new Map<
    string,
    (req: ModelExtractRequest) => Promise<ExtractedPlanCandidate> | ExtractedPlanCandidate
  >();

  private readonly delayMs: number;

  constructor(delayMs = 0) {
    this.delayMs = delayMs;
  }

  setCustomHandler(
    sourceId: string,
    handler: (req: ModelExtractRequest) => Promise<ExtractedPlanCandidate> | ExtractedPlanCandidate,
  ): void {
    this.customHandlers.set(sourceId, handler);
  }

  async extractPlanFacts(req: ModelExtractRequest): Promise<ModelExtractResponse> {
    if (req.signal?.aborted) {
      throw new Error('ABORTED');
    }

    if (this.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.delayMs);
        req.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new Error('ABORTED'));
          },
          { once: true },
        );
      });
    }

    this.callCount += 1;

    const custom = this.customHandlers.get(req.sourceId);
    if (custom) {
      const candidate = await custom(req);
      return {
        modelId: this.modelId,
        candidate,
        usage: { inputTokens: 320, outputTokens: 120, estimatedCostUsd: 0.0012 },
      };
    }

    const candidate = parseBenchmarkText(req.visibleText);
    return {
      modelId: this.modelId,
      candidate,
      usage: { inputTokens: 320, outputTokens: 120, estimatedCostUsd: 0.0012 },
    };
  }
}

function findLineContaining(text: string, regex: RegExp): string | undefined {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.find((line) => regex.test(line));
}

function parseBenchmarkText(visibleText: string): ExtractedPlanCandidate {
  const lines = visibleText.split('\n').map((l) => l.trim()).filter(Boolean);
  const planName = lines[0] ?? '未知方案';

  // T05 support: separate annual-equivalent price and actual monthly price when both appear
  const annualEqMatch = visibleText.match(/年付折合(?:每人每月)?\s*(\d+(?:\.\d+)?)\s*元/);
  const explicitMonthlyMatch = visibleText.match(/(?:实际)?月付(?:每人每月|每人)?\s*(\d+(?:\.\d+)?)\s*元/);
  const genericPriceMatch = visibleText.match(/每人(?:每月)?\s*(\d+(?:\.\d+)?)\s*元/);

  const annualEquivalentMonthlyPrice = annualEqMatch ? Number(annualEqMatch[1]) : null;
  let unitPriceMonthly: number | null = null;
  if (explicitMonthlyMatch) {
    unitPriceMonthly = Number(explicitMonthlyMatch[1]);
  } else if (genericPriceMatch) {
    unitPriceMonthly = Number(genericPriceMatch[1]);
  }

  const minSeatsMatch = visibleText.match(/(?:至少|最低)\s*(\d+)\s*席/);
  const minSeats = minSeatsMatch ? Number(minSeatsMatch[1]) : 1;

  const annualOnly = /仅按年付费|仅支持按年/.test(visibleText);
  const supportsMonthlyExplicit = /支持按月付款|可月付|月付每人|实际月付/.test(visibleText);
  const monthlySupported = annualOnly ? false : supportsMonthlyExplicit ? true : null;
  const annualSupported = /按年|年付/.test(visibleText) ? true : null;

  let supportsGuests: boolean | null = null;
  if (/不包含(?:外部)?访客|不支持(?:外部)?访客/.test(visibleText)) {
    supportsGuests = false;
  } else if (/含(?:外部)?访客|包含(?:外部)?访客|支持(?:外部)?访客/.test(visibleText)) {
    supportsGuests = true;
  }

  const priceLine = findLineContaining(visibleText, /\d+\s*元/);
  const billingLine = findLineContaining(visibleText, /月付|按月|年付|按年/);
  const guestsLine = findLineContaining(visibleText, /访客/);
  const minSeatsLine = findLineContaining(visibleText, /席/);

  return {
    planName,
    unitPriceMonthly,
    annualEquivalentMonthlyPrice,
    currency: 'CNY',
    minSeats,
    monthlySupported,
    annualSupported,
    supportsGuests,
    quotes: {
      price: priceLine,
      billing: billingLine,
      guests: guestsLine,
      minSeats: minSeatsLine,
    },
  };
}

export * from './openai-compatible.ts';
