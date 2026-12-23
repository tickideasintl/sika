const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const core = path.resolve(__dirname, "../packages/core");
const nodeModules = path.resolve(__dirname, "node_modules");

config.watchFolders = [...(config.watchFolders ?? []), core];
config.resolver.nodeModulesPaths = [nodeModules];
config.resolver.extraNodeModules = { ...config.resolver.extraNodeModules, "@sika/core": core };
const resolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const fromCore = context.originModulePath.startsWith(core + path.sep);
  const resolverContext = fromCore ? { ...context, disableHierarchicalLookup: true } : context;
  return (resolveRequest ?? context.resolveRequest)(resolverContext, moduleName, platform);
};

module.exports = config;
