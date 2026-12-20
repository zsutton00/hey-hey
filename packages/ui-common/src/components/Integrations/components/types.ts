import type { IntegrationType } from "../../../api";

// Base interface for all integration configs
interface BaseIntegrationConfig {
  type: IntegrationType;
}

// Jira specific configuration
export interface JiraIntegrationConfig extends BaseIntegrationConfig {
  type: "JIRA";
  serverUrl: string;
  email: string;
  apiToken: string;
  projectKey?: string;
  instanceType: "cloud" | "server";
}

// Form data interfaces
export interface BaseFormData {
  name: string;
  description: string;
}

export interface JiraFormData {
  serverUrl: string;
  email: string;
  apiToken: string;
  projectKey: string;
  instanceType: "cloud" | "server";
}

// Test result interface
export interface TestResult {
  success: boolean;
  message: string;
}
