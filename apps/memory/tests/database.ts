import { createTestDatabase as createDatabase, type TestDatabase } from "@threahq/backend-common/test-database"

const DEFAULT_TEST_DATABASE_URL = "postgresql://threa:threa@localhost:5455/threa_memory_test"

/** `baseUrl` names the server and the database-name prefix; another package's tests pass their own. */
export function createTestDatabase(
  label: string,
  baseUrl: string = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL
): Promise<TestDatabase> {
  return createDatabase({ baseUrl, label })
}
