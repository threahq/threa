# Only adopt DNS records owned by this application. Pages and mail records have separate owners.
variable "edge" {
  type = object({
    zone_id      = string
    route_id     = string
    route        = string
    namespace_id = string
    namespace    = string
    records = map(object({
      id      = string
      name    = string
      type    = string
      content = string
      proxied = bool
      ttl     = number
    }))
  })
  default = null
}

locals {
  routers = var.edge == null ? {} : { workspace = var.edge }
  records = var.edge == null ? {} : var.edge.records
}

import {
  for_each = var.import_existing ? local.routers : {}
  to       = cloudflare_workers_kv_namespace.regions[each.key]
  id       = "${var.account_id}/${each.value.namespace_id}"
}

resource "cloudflare_workers_kv_namespace" "regions" {
  for_each   = local.routers
  account_id = var.account_id
  title      = each.value.namespace

  lifecycle {
    prevent_destroy = true
  }
}

import {
  for_each = var.import_existing ? local.routers : {}
  to       = cloudflare_workers_route.router[each.key]
  id       = "${each.value.zone_id}/${each.value.route_id}"
}

resource "cloudflare_workers_route" "router" {
  for_each = local.routers
  zone_id  = each.value.zone_id
  pattern  = each.value.route
  script   = "workspace-router"

  lifecycle {
    prevent_destroy = true
  }
}

import {
  for_each = var.import_existing ? local.records : {}
  to       = cloudflare_dns_record.application[each.key]
  id       = "${var.edge.zone_id}/${each.value.id}"
}

resource "cloudflare_dns_record" "application" {
  for_each = local.records
  zone_id  = var.edge.zone_id
  name     = each.value.name
  type     = each.value.type
  content  = each.value.content
  proxied  = each.value.proxied
  ttl      = each.value.ttl

  lifecycle {
    prevent_destroy = true
  }
}
