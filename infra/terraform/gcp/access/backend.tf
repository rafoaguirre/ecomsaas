terraform {
  required_version = "~> 1.5.5"

  cloud {
    organization = "rafoaguirre"
    hostname     = "app.terraform.io"
    workspaces {
      tags = ["ecomsaas", "stack:gcp", "layer:access", "env:demo"]
    }
  }


  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}
