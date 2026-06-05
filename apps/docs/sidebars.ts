import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  mainSidebar: [
    'intro',
    {
      type: 'category',
      label: 'Architecture',
      collapsed: false,
      items: [
        'architecture/overview',
        'architecture/monorepo-layout',
        'architecture/event-sourcing',
        'architecture/multi-tenancy',
        'architecture/versioning',
        'architecture/security',
      ],
    },
    {
      type: 'category',
      label: 'Apps',
      collapsed: false,
      items: ['apps/web', 'apps/api', 'apps/worker'],
    },
    {
      type: 'category',
      label: 'Packages',
      collapsed: false,
      items: [
        'packages/sdk',
        'packages/units-utils',
        'packages/units-cli',
        'packages/engine',
        'packages/db',
        'packages/auth',
        'packages/shared',
        'packages/ui',
        'packages/config',
      ],
    },
    {
      type: 'category',
      label: 'Contracts',
      collapsed: true,
      items: ['contracts/overview'],
    },
    'testing',
    {
      type: 'category',
      label: 'Development',
      collapsed: true,
      items: ['development/setup', 'development/workflows', 'development/conventions'],
    },
    {
      type: 'category',
      label: 'Reference',
      collapsed: true,
      items: ['reference/glossary'],
    },
  ],
};

export default sidebars;
