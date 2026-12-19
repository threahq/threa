mock_provider "cloudflare" {}

variables {
  import_existing = false
  account_id      = "0123456789abcdef0123456789abcdef"
  backup_bucket   = "fixture-backups"
  notice_bucket   = "fixture-notices"
}

run "storage_only" {
  command = plan
  assert {
    condition     = cloudflare_r2_bucket.storage["backups"].jurisdiction == "eu" && cloudflare_r2_bucket.storage["notices"].jurisdiction == "default"
    error_message = "The backup bucket must stay in the EU jurisdiction."
  }
}

run "edge_with_notice_access" {
  command = plan
  variables {
    edge = {
      zone_id      = "0123456789abcdef0123456789abcdef"
      route_id     = "0123456789abcdef0123456789abcdef"
      route        = "chat.example.com/api/*"
      namespace_id = "0123456789abcdef0123456789abcdef"
      namespace    = "example-regions"
      records = {
        chat = { id = "0123456789abcdef0123456789abcdef", type = "CNAME", name = "chat.example.com", content = "app.example.com", ttl = 1, proxied = true }
      }
    }
    notice_access = {
      application_id  = "11111111-1111-4111-8111-111111111111"
      name            = "Example"
      domain          = "chat.example.com/ops/service-notice"
      service_policy  = { id = "22222222-2222-4222-8222-222222222222", name = "Client", token_id = "33333333-3333-4333-8333-333333333333" }
      operator_policy = { id = "44444444-4444-4444-8444-444444444444", name = "Operator", email = "operator@example.com" }
    }
  }

  assert {
    condition     = length(cloudflare_zero_trust_access_application.notices["notices"].policies) == 2 && length(cloudflare_dns_record.application) == 1
    error_message = "Manage both operator paths and only the selected DNS record."
  }
}
