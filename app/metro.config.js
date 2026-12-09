const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);

config.transformer = {
  ...config.transformer,
  minifierConfig: {
    ...(config.transformer?.minifierConfig || {}),
    compress: {
      ...(config.transformer?.minifierConfig?.compress || {}),
      drop_console: true,
      drop_debugger: true,
      passes: 2,
    },
    output: {
      ...(config.transformer?.minifierConfig?.output || {}),
      comments: false,
    },
  },
};

module.exports = withNativeWind(config, { input: './global.css' });
