module.exports = function (api) {
    const isProduction = api.env('production');
    api.cache.using(() => (isProduction ? 'prod' : 'non-prod'));

    return {
        presets: [
            ['babel-preset-expo', { jsxImportSource: 'nativewind' }],
            'nativewind/babel',
        ],
        plugins: isProduction ? ['./scripts/babel-remove-console.js'] : [],
    };
};