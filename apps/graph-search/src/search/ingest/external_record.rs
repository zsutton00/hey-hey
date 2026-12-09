use serde::Deserialize;
use serde_json::{Value, json};

use super::{Ingest, error::IngestError, event::Event};
use crate::search::wire::{Document, Level};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payload {
    organization_id: String,
    project_id: String,
    external_record: Record,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    id: String,
    organization_id: String,
    project_id: String,
    pub(crate) display_label: String,
    pub(crate) provider: String,
    pub(crate) record_type: String,
    observed_at: String,
    source_updated_at: Option<String>,
    locator: Locator,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Locator {
    #[serde(rename = "GITHUB_PULL_REQUEST", rename_all = "camelCase")]
    GitHubPullRequest {
        repository_name: String,
        pull_request_number: u64,
    },
    #[serde(rename = "GITHUB_ISSUE", rename_all = "camelCase")]
    GitHubIssue {
        repository_name: String,
        issue_number: u64,
    },
}

impl Locator {
    /// The `owner/repository #number` text people search by.
    fn reference(&self) -> String {
        match self {
            Self::GitHubPullRequest {
                repository_name,
                pull_request_number,
            } => format!("{repository_name} #{pull_request_number}"),
            Self::GitHubIssue {
                repository_name,
                issue_number,
            } => format!("{repository_name} #{issue_number}"),
        }
    }
}

pub(crate) fn parse(event: &Value) -> Result<Record, IngestError> {
    let event = Event::<Payload>::parse(event)?;
    let payload = event.payload;
    let record = payload.external_record;
    if record.id != event.aggregate_id
        || record.organization_id != payload.organization_id
        || record.project_id != payload.project_id
    {
        return Err(IngestError::rejected(
            "External Record identity or scope mismatch",
        ));
    }
    Ok(record)
}

pub(super) async fn handle(ingest: &Ingest, event: &Value) -> Result<(), IngestError> {
    let record = parse(event)?;
    let kind = "external_record";
    let metadata = json!({
        "id": record.id,
        "organizationId": record.organization_id,
        "projectId": record.project_id,
        "type": kind,
        "title": record.display_label,
        "provider": record.provider,
        "recordType": record.record_type,
    });
    let text = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        record.display_label,
        record.provider,
        record.record_type,
        record.locator.reference(),
        record.observed_at,
        record.source_updated_at.as_deref().unwrap_or_default(),
    );
    ingest
        .store(Document {
            id: record.id,
            organization_id: record.organization_id,
            project_id: Some(record.project_id),
            kind: kind.into(),
            title: record.display_label,
            text,
            level: Level::Document,
            metadata: metadata
                .as_object()
                .cloned()
                .expect("metadata is an object"),
            task_type: None,
            created_at: None,
            updated_at: None,
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::{json, parse};

    #[test]
    fn external_record_event_rejects_a_snapshot_from_another_project() {
        let mut event = json!({
            "id": "evt-42",
            "type": "external_record.updated",
            "aggregateId": "c172051e-0d67-4157-b9e3-4cbdcb595d71",
            "payload": {
                "payloadType": "external_record.updated",
                "organizationId": "4b843de8-63c7-48c6-8ef0-e2ae15c25aea",
                "projectId": "8dd99991-38ad-4cc3-987e-3f51052b2bb9",
                "externalRecord": {
                    "id": "c172051e-0d67-4157-b9e3-4cbdcb595d71",
                    "organizationId": "4b843de8-63c7-48c6-8ef0-e2ae15c25aea",
                    "projectId": "8dd99991-38ad-4cc3-987e-3f51052b2bb9",
                    "integrationId": "18818ff7-4f2b-4d50-9730-680a24912663",
                    "displayLabel": "Fix retry scheduling for background jobs",
                    "provider": "GITHUB",
                    "recordType": "GITHUB_PULL_REQUEST",
                    "externalIdentity": "4837291",
                    "sourceUrl": "https://github.com/example/worker/pull/42",
                    "revision": "2",
                    "schemaVersion": 1,
                    "locator": {
                        "type": "GITHUB_PULL_REQUEST",
                        "repositoryName": "example/worker",
                        "pullRequestNumber": 42
                    },
                    "observedAt": "2026-11-25T12:30:00Z"
                }
            }
        });
        assert!(parse(&event).is_ok());
        event["payload"]["projectId"] = json!("d5f2e610-62a8-480d-a9e2-0ef85770c946");
        assert!(parse(&event).is_err());
    }
}
