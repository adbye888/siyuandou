const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'jjzl-douyin-cloud',
      script: 'apps/cloud-server/dist/index.js',
      cwd: path.resolve(__dirname, '../..'),
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: '3900',
        CLOUD_DATA_DIR: path.resolve(__dirname, '../../cloud-data'),
        // ADMIN_USERNAME: 'admin',
        // ADMIN_PASSWORD: '请改成你自己的强密码',
        // CLOUD_SECRET: '请改成32位以上随机密钥字符串',
      },
    },
  ],
};
