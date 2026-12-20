/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'core-no-ui-features-state',
      comment:
        'src/core/** must remain independent of src/ui/**, src/features/**, and src/state/**.',
      severity: 'error',
      from: {
        path: '^src/core/'
      },
      to: {
        path: '^src/(ui|features|state)/'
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
