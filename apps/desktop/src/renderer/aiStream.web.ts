// Web and desktop intentionally share the same stateless Responses stream path. Upstream protocol
// selection and conversion belong to the CAD backend, so the Web adapter has no provider branch.
export { startAiStream } from '../../../ui/src/services/aiStream';
