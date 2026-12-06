const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'tactical-server',
      cwd: __dirname,
      script: path.join(__dirname, 'packages/server/dist/index.js'),
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: process.env.PORT || '8080',
      },
    },
  ],
};
