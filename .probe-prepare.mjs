import { prepareSelfHostedRuntime } from './build/prepare-runtime.mjs'

await prepareSelfHostedRuntime('.output/server')
console.log('prepare-runtime OK')
