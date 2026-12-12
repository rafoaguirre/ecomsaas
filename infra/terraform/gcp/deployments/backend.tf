terraform {
  required_version = "~> 1.5.5"

  cloud {
    organization = "rafoaguirre"
    hostname     = "app.terraform.io"
    workspaces {
      tags = ["ecomsaas", "stack:gcp", "layer:deployments", "env:demo"]
    }
  }

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.0"
    }
  }
}
