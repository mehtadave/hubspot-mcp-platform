import type { Client } from '@hubspot/api-client';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export class HubSpotValidator {
  private propertyCache: Map<string, { props: PropertyDef[]; fetchedAt: number }> = new Map();
  private cacheTTL = 5 * 60 * 1000; // 5 minutes

  async validateProperties(
    objectType: string,
    properties: Record<string, string>,
    client: Client
  ): Promise<ValidationResult> {
    const validProps = await this.getProperties(objectType, client);
    const validNames = new Set(validProps.map((p) => p.name));
    const errors: string[] = [];

    for (const [key, value] of Object.entries(properties)) {
      if (!validNames.has(key)) {
        errors.push(`Unknown property '${key}' on ${objectType}. Run list_properties to see valid options.`);
        continue;
      }
      const prop = validProps.find((p) => p.name === key)!;
      const typeError = this.validateType(prop, value);
      if (typeError) errors.push(typeError);
    }

    return { valid: errors.length === 0, errors };
  }

  async validateAssociation(
    fromType: string,
    toType: string,
    client: Client
  ): Promise<boolean> {
    try {
      const schema = await client.crm.associations.v4.schema.definitionsApi.getAll(fromType, toType);
      return schema.results.length > 0;
    } catch {
      return false;
    }
  }

  private async getProperties(objectType: string, client: Client): Promise<PropertyDef[]> {
    const cached = this.propertyCache.get(objectType);
    if (cached && Date.now() - cached.fetchedAt < this.cacheTTL) {
      return cached.props;
    }

    const response = await client.crm.properties.coreApi.getAll(objectType);
    const props: PropertyDef[] = response.results.map((p) => ({
      name: p.name,
      type: p.type,
      label: p.label,
      options: p.options?.map((o) => o.value) || [],
    }));

    this.propertyCache.set(objectType, { props, fetchedAt: Date.now() });
    return props;
  }

  private validateType(prop: PropertyDef, value: string): string | null {
    switch (prop.type) {
      case 'number':
        if (isNaN(Number(value))) return `Property '${prop.name}' expects a number, got '${value}'`;
        break;
      case 'date':
      case 'datetime':
        if (isNaN(Date.parse(value))) return `Property '${prop.name}' expects a valid date, got '${value}'`;
        break;
      case 'enumeration':
        if (prop.options.length > 0 && !prop.options.includes(value)) {
          return `Property '${prop.name}' must be one of: ${prop.options.join(', ')}`;
        }
        break;
      case 'bool':
        if (value !== 'true' && value !== 'false') {
          return `Property '${prop.name}' expects true/false, got '${value}'`;
        }
        break;
    }
    return null;
  }
}

interface PropertyDef {
  name: string;
  type: string;
  label: string;
  options: string[];
}

// Shared singleton
export const validator = new HubSpotValidator();
