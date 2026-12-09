package io.github.mikekmiller.openboard

import org.junit.Assert.assertEquals
import org.junit.Test

class FiltersTest {
    @Test
    fun deletedLabelsModulesAndAssigneesDropOutOfSavedFilters() {
        val saved = Filters(
            priorities = setOf(Priority.High),
            labels = setOf("bug", "gone"),
            module = "old-module",
            assignees = setOf("dana", "left", Filters.UNASSIGNED),
        )
        val kept = saved.within(labels = setOf("bug"), modules = setOf("launch"), assignees = setOf("dana"))
        assertEquals(Filters(priorities = setOf(Priority.High), labels = setOf("bug"), assignees = setOf("dana", Filters.UNASSIGNED)), kept)
        assertEquals(saved, saved.within(setOf("bug", "gone"), setOf("old-module"), setOf("dana", "left")))
    }
}
