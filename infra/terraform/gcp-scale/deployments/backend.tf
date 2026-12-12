terraform {
  required_version = "~> 1.5.5"

  cloud {
    organization = "rafoaguirre"
    hostname     = "app.terraform.io"
    # Terraform 1.5.x allows only constant values in this block, so environment
    # selection must happen via the Terraform Cloud workspace used for the run.
    workspaces {
      tags = ["ecomsaas", "stack:gcp-scale", "layer:deployments"]
    }
  }

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 5.0"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.0"
    }
  }
}
