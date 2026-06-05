/**
 * Boots a UnitRegistry at app startup and decorates `app.units`.
 * Used by GET /api/units and any future server-side validation that needs
 * to know which packs/units exist.
 */
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import { bootRegistry, type UnitRegistry } from '../registry/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    units: UnitRegistry;
  }
}

const unitsPluginImpl: FastifyPluginAsync = async (app: FastifyInstance) => {
  const { registry, discovered } = await bootRegistry();
  app.decorate('units', registry);
  app.log.info({ packs: discovered.length }, 'unit registry booted');
};

export const unitsPlugin: FastifyPluginAsync = fp(unitsPluginImpl, { name: 'ncb-units' });
