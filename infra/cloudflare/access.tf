variable "notice_access" {
  type = object({
    application_id  = string
    name            = string
    domain          = string
    service_policy  = object({ id = string, name = string, token_id = string })
    operator_policy = object({ id = string, name = string, email = string })
  })
  default = null
}

locals {
  access = var.notice_access == null ? {} : { notices = var.notice_access }
}

import {
  for_each = var.import_existing ? local.access : {}
  to       = cloudflare_zero_trust_access_policy.agent[each.key]
  id       = "${var.account_id}/${each.value.service_policy.id}"
}

resource "cloudflare_zero_trust_access_policy" "agent" {
  for_each   = local.access
  account_id = var.account_id
  name       = each.value.service_policy.name
  decision   = "non_identity"
  include    = [{ service_token = { token_id = each.value.service_policy.token_id } }]
}

import {
  for_each = var.import_existing ? local.access : {}
  to       = cloudflare_zero_trust_access_policy.operator[each.key]
  id       = "${var.account_id}/${each.value.operator_policy.id}"
}

resource "cloudflare_zero_trust_access_policy" "operator" {
  for_each   = local.access
  account_id = var.account_id
  name       = each.value.operator_policy.name
  decision   = "allow"
  include    = [{ email = { email = each.value.operator_policy.email } }]
}

import {
  for_each = var.import_existing ? local.access : {}
  to       = cloudflare_zero_trust_access_application.notices[each.key]
  id       = "accounts/${var.account_id}/${each.value.application_id}"
}

resource "cloudflare_zero_trust_access_application" "notices" {
  for_each                   = local.access
  account_id                 = var.account_id
  name                       = each.value.name
  domain                     = each.value.domain
  type                       = "self_hosted"
  session_duration           = "8h"
  http_only_cookie_attribute = true
  app_launcher_visible       = false
  policies = [
    { id = cloudflare_zero_trust_access_policy.agent[each.key].id, precedence = 1 },
    { id = cloudflare_zero_trust_access_policy.operator[each.key].id, precedence = 2 }
  ]

  lifecycle {
    prevent_destroy = true
  }
}
