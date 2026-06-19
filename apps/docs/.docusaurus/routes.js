import React from 'react';
import ComponentCreator from '@docusaurus/ComponentCreator';

export default [
  {
    path: '/',
    component: ComponentCreator('/', 'e75'),
    routes: [
      {
        path: '/',
        component: ComponentCreator('/', '0b6'),
        routes: [
          {
            path: '/',
            component: ComponentCreator('/', 'c97'),
            routes: [
              {
                path: '/apps/api',
                component: ComponentCreator('/apps/api', 'd27'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/apps/web',
                component: ComponentCreator('/apps/web', 'f62'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/apps/worker',
                component: ComponentCreator('/apps/worker', 'd71'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/architecture/event-sourcing',
                component: ComponentCreator('/architecture/event-sourcing', 'c50'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/architecture/monorepo-layout',
                component: ComponentCreator('/architecture/monorepo-layout', '84c'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/architecture/multi-tenancy',
                component: ComponentCreator('/architecture/multi-tenancy', '6ab'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/architecture/overview',
                component: ComponentCreator('/architecture/overview', 'fd5'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/architecture/security',
                component: ComponentCreator('/architecture/security', '519'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/architecture/versioning',
                component: ComponentCreator('/architecture/versioning', 'a95'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/contracts/overview',
                component: ComponentCreator('/contracts/overview', '50a'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/development/conventions',
                component: ComponentCreator('/development/conventions', 'e13'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/development/setup',
                component: ComponentCreator('/development/setup', 'da1'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/development/workflows',
                component: ComponentCreator('/development/workflows', '9bd'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/auth',
                component: ComponentCreator('/packages/auth', '271'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/config',
                component: ComponentCreator('/packages/config', '335'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/db',
                component: ComponentCreator('/packages/db', '9a4'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/engine',
                component: ComponentCreator('/packages/engine', '5e5'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/sdk',
                component: ComponentCreator('/packages/sdk', '772'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/shared',
                component: ComponentCreator('/packages/shared', 'c71'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/ui',
                component: ComponentCreator('/packages/ui', '236'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/unit-packs',
                component: ComponentCreator('/packages/unit-packs', '6d9'),
                exact: true,
              },
              {
                path: '/packages/units-cli',
                component: ComponentCreator('/packages/units-cli', 'ba1'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/packages/units-utils',
                component: ComponentCreator('/packages/units-utils', '594'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/reference/glossary',
                component: ComponentCreator('/reference/glossary', '4c9'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/testing',
                component: ComponentCreator('/testing', '708'),
                exact: true,
                sidebar: 'mainSidebar',
              },
              {
                path: '/',
                component: ComponentCreator('/', 'e98'),
                exact: true,
                sidebar: 'mainSidebar',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    path: '*',
    component: ComponentCreator('*'),
  },
];
