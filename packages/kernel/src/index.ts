// Kernel: platform-neutral entry (API client, hooks, types). No react-native imports here.
export {
  configureReporting,
  isReportingEnabled,
  report,
  scrubContext,
  scrubError,
  scrubText,
} from './report';
export type {
  ReportContext,
  ReportedError,
  ReportProvider,
  ReportTags,
  SafeContext,
} from './report';
