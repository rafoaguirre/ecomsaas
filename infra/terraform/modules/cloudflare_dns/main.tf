terraform {
  required_version = "~> 1.5.5"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.0"
    }
  }
}

variable "zone_id" {
  type = string
}

variable "records" {
  description = "List of DNS records to create."
  type = list(object({
    name    = string
    type    = string
    value   = string
    ttl     = optional(number, 300)
    proxied = optional(bool, false)
  }))
  default = []
}

resource "cloudflare_record" "this" {
  for_each = { for r in var.records : "${r.type}-${r.name}" => r }

  zone_id = var.zone_id
  name    = each.value.name
  type    = each.value.type
  content = each.value.value
  ttl     = each.value.proxied ? 1 : each.value.ttl
  proxied = each.value.proxied
}
