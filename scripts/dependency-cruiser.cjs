/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Circular dependencies inside src/** are forbidden.',
      severity: 'error',
      from: {},
      to: {
        circular: true
      }
    },
    {
      name: 'core-no-features-state-app',
      comment:
        'src/core/** must remain independent of src/features/**, src/state/**, and root app composition files.',
      severity: 'error',
      from: {
        path: '^src/core/'
      },
      to: {
        path: '^src/(features|state)/|^src/(App\\.tsx|app-.*\\.ts|main\\.tsx)$'
      }
    },
    {
      name: 'core-no-capacitor',
      comment: 'src/core/** must remain platform-agnostic and must not import @capacitor/*.',
      severity: 'error',
      from: {
        path: '^src/core/'
      },
      to: {
        path: '(^node_modules/@capacitor/|^@capacitor/)'
      }
    },
    {
      name: 'core-no-runtime-transports',
      comment:
        'src/core/** may only depend on src/transports/types.ts contracts, not runtime transport implementations.',
      severity: 'error',
      from: {
        path: '^src/core/'
      },
      to: {
        path: '^src/transports/',
        pathNot: '^src/transports/types\\.ts$'
      }
    },
    {
      name: 'state-no-upper-or-io-layers',
      comment:
        'src/state/** must not import src/features/**, src/storage/**, src/transports/**, or root app composition files.',
      severity: 'error',
      from: {
        path: '^src/state/'
      },
      to: {
        path: '^src/(features|storage|transports)/|^src/(App\\.tsx|app-.*\\.ts|main\\.tsx)$'
      }
    },
    {
      name: 'storage-no-upper-or-transport-layers',
      comment:
        'src/storage/** must not import src/features/**, src/state/**, src/transports/**, or root app composition files.',
      severity: 'error',
      from: {
        path: '^src/storage/'
      },
      to: {
        path: '^src/(features|state|transports)/|^src/(App\\.tsx|app-.*\\.ts|main\\.tsx)$'
      }
    },
    {
      name: 'transports-no-upper-or-storage-layers',
      comment:
        'src/transports/** must not import src/features/**, src/state/**, src/storage/**, or root app composition files.',
      severity: 'error',
      from: {
        path: '^src/transports/'
      },
      to: {
        path: '^src/(features|state|storage)/|^src/(App\\.tsx|app-.*\\.ts|main\\.tsx)$'
      }
    },
    {
      name: 'features-no-cross-feature-internals',
      comment:
        'src/features/<A>/** must not import internals of src/features/<B>/**; use src/features/<B>/index.ts.',
      severity: 'error',
      from: {
        path: '^src/features/([^/]+)/'
      },
      to: {
        path: '^src/features/([^/]+)/',
        pathNot: ['^src/features/$1/', '^src/features/[^/]+/index\\.ts$']
      }
    },
    {
      name: 'features-no-app-root',
      comment:
        'src/features/** must not import root composition files (App.tsx, app-runtime.ts, app-hosts.ts, main.tsx).',
      severity: 'error',
      from: {
        path: '^src/features/'
      },
      to: {
        path: '^src/(App\\.tsx|app-.*\\.ts|main\\.tsx)$'
      }
    }
  ],
  options: {
    doNotFollow: {
      path: ['node_modules']
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json'
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings']
    },
    reporterOptions: {
      text: {
        highlightFocused: true
      }
    }
  }
};
