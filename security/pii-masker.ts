export class PIIMasker {
  private patterns: Array<{ name: string; regex: RegExp; replacement: string }> = [
    { name: 'email', regex: /[\w.+-]+@[\w.-]+\.\w+/g, replacement: '[EMAIL]' },
    { name: 'phone', regex: /\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g, replacement: '[PHONE]' },
    { name: 'ssn', regex: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[SSN]' },
    { name: 'credit_card', regex: /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, replacement: '[CARD]' },
    { name: 'ip_address', regex: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, replacement: '[IP]' },
  ];

  mask(text: string): string {
    let masked = text;
    for (const { regex, replacement } of this.patterns) {
      masked = masked.replace(regex, replacement);
    }
    return masked;
  }

  maskObject(obj: unknown): unknown {
    if (typeof obj === 'string') return this.mask(obj);
    if (Array.isArray(obj)) return obj.map((item) => this.maskObject(item));
    if (obj && typeof obj === 'object') {
      return Object.fromEntries(
        Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, this.maskObject(v)])
      );
    }
    return obj;
  }
}
