terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Binary Authorization policy: only signed images from the project's CI
# attestor may deploy to an enforcing Cloud Run service. Operators must
# publish attestations for release and rollback digests before enforcement.
#
# The signer's public key (PKIX-PEM) is supplied as input so this module is
# self-contained and does not require KMS read permissions at plan time.

variable "project_id" { type = string }

variable "attestor_name" {
  type    = string
  default = "built-by-ci"
}

variable "note_id" {
  type    = string
  default = "built-by-ci-note"
}

variable "signer_public_key_pem" {
  type        = string
  description = "PKIX-PEM public key whose private half lives in KMS and is held by CI."
}

variable "signer_signature_algorithm" {
  type        = string
  default     = "RSA_PSS_2048_SHA256"
  description = "Signature algorithm used by the signer (must match the KMS key version)."
}

variable "signer_key_id" {
  type        = string
  description = "Identifier (any unique string) recorded with the public key entry. Conventionally the KMS resource name."
}

resource "google_container_analysis_note" "ci" {
  project = var.project_id
  name    = var.note_id

  attestation_authority {
    hint {
      human_readable_name = "Built by CI"
    }
  }
}

resource "google_binary_authorization_attestor" "ci" {
  project = var.project_id
  name    = var.attestor_name

  attestation_authority_note {
    note_reference = google_container_analysis_note.ci.name

    public_keys {
      id = var.signer_key_id

      pkix_public_key {
        public_key_pem      = var.signer_public_key_pem
        signature_algorithm = var.signer_signature_algorithm
      }
    }
  }
}

resource "google_binary_authorization_policy" "this" {
  project = var.project_id

  default_admission_rule {
    evaluation_mode  = "REQUIRE_ATTESTATION"
    enforcement_mode = "ENFORCED_BLOCK_AND_AUDIT_LOG"
    require_attestations_by = [
      google_binary_authorization_attestor.ci.name,
    ]
  }

  global_policy_evaluation_mode = "ENABLE"
}

output "attestor_name" {
  value = google_binary_authorization_attestor.ci.name
}

output "note_name" {
  value = google_container_analysis_note.ci.name
}
