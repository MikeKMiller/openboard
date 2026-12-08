using OpenBoard.Core;
using Xunit;

namespace OpenBoard.Core.Tests;

public class ModelTests
{
    [Fact]
    public void OpensTheLastProjectOnLaunch()
    {
        using var temp = new TempStore(seeded: true);
        var settings = AppSettings.InMemory();
        var read = temp.Store.Projects(false)[1];
        settings.Set(SettingKey.LastProjectId, read.Id);
        Assert.Equal(read.Id, temp.Model(settings).Destination.ProjectId);
        settings.Set(SettingKey.LaunchPage, LaunchPage.Home);
        Assert.True(temp.Model(settings).Destination.IsHome);
    }

    [Fact]
    public void HomeLoadsEveryProjectsTasks()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.Destination = Destination.Home;
        Assert.Equal(18, model.Tasks.Count);
        Assert.Empty(model.Lanes);
    }

    [Fact]
    public void OnlyOnePresentationIsOpen()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.IsSearching = true;
        model.BeginNewTask();
        Assert.False(model.IsSearching);
        Assert.NotNull(model.TaskDraft);
        model.IsManagingProjects = true;
        Assert.Null(model.TaskDraft);
        Assert.Equal(Presentation.ManageProjects, model.OpenPresentation);
        model.CloseAll();
        Assert.Null(model.OpenPresentation);
    }

    [Fact]
    public void FiltersNarrowTheBoard()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        var web = model.Projects[0];
        model.Destination = Destination.Project(web.Id);
        var todo = model.BoardLanes.First(lane => lane.Status == TaskStatus.Todo);
        Assert.Equal(3, model.VisibleTasks(todo).Count);
        model.PriorityFilter = new() { Priority.Urgent };
        Assert.Single(model.VisibleTasks(todo));
        Assert.True(model.HasActiveFilters);
        model.ClearFilters();
        model.KindFilter = new() { TaskKind.Improvement };
        Assert.Equal("Compress hero images", model.VisibleTasks(todo).Single().Title);
        var bug = model.Labels.First(label => label.Name == "Bug");
        model.ShowWorkItems(label: bug);
        Assert.Single(model.VisibleTasks(todo));
        model.Destination = Destination.Home;
        Assert.False(model.HasActiveFilters);
    }

    [Fact]
    public void CreatesAndEditsWorkItemsFromDrafts()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.Destination = Destination.Project(model.Projects[0].Id);
        model.BeginNewTask();
        var draft = model.TaskDraft!;
        Assert.Equal(TaskStatus.Todo, model.Lanes.First(lane => lane.Id == draft.LaneId).Status);
        draft.Title = "Add a sitemap";
        draft.Priority = Priority.High;
        draft.LabelIds = new() { model.Labels[0].Id };
        Assert.True(model.Create(draft));
        Assert.True(model.WaitForStore());
        var task = model.Tasks.Single(item => item.Title == "Add a sitemap");
        Assert.Equal(Priority.High, task.Priority);
        Assert.Single(task.LabelIds);

        var edit = TaskDraft.Editing(task);
        edit.Title = "  Add a sitemap.xml ";
        edit.LaneId = model.BoardLanes.First(lane => lane.Status == TaskStatus.Done).Id;
        Assert.True(model.Apply(edit));
        Assert.True(model.WaitForStore());
        task = model.Tasks.Single(item => item.Id == task.Id);
        Assert.Equal("Add a sitemap.xml", task.Title);
        Assert.Equal(TaskStatus.Done, task.Status);
        edit.Title = " ";
        Assert.False(model.Apply(edit));
    }

    [Fact]
    public void NewTasksGoWhereTheSettingSays()
    {
        using var temp = new TempStore(seeded: true);
        var settings = AppSettings.InMemory();
        var model = temp.Model(settings);
        model.Destination = Destination.Project(model.Projects[0].Id);
        var todo = model.BoardLanes.First(lane => lane.Status == TaskStatus.Todo);
        model.AddTask("Last", todo);
        Assert.True(model.WaitForStore());
        Assert.Equal("Last", model.TasksIn(todo)[^1].Title);
        settings.Set(SettingKey.NewTaskPosition, NewTaskPosition.Top);
        model.AddTask("First", todo);
        Assert.True(model.WaitForStore());
        Assert.Equal("First", model.TasksIn(todo)[0].Title);
    }

    [Fact]
    public void MovesTasksBetweenLanes()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.Destination = Destination.Project(model.Projects[0].Id);
        var task = model.Tasks.First(item => item.Title == "Compress hero images");
        Assert.True(model.CanMoveTask(task, 1));
        model.MoveTaskByLanes(task, 1);
        Assert.Equal(TaskStatus.Doing, model.Tasks.First(item => item.Id == task.Id).Status);
        var review = model.Lanes.First(lane => lane.Name == "Review");
        model.MoveTask(task.Id, review, 0);
        Assert.Equal(review.Id, model.TasksIn(review)[0].LaneId);
        Assert.Equal(task.Id, model.TasksIn(review)[0].Id);
    }

    [Fact]
    public void DeletingALaneMovesItsTasksLeft()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.Destination = Destination.Project(model.Projects[0].Id);
        var review = model.Lanes.First(lane => lane.Name == "Review");
        var receiving = model.LaneReceivingTasks(review)!;
        Assert.Equal(TaskStatus.Doing, receiving.Status);
        model.DeleteLane(review);
        Assert.True(model.WaitForStore());
        Assert.DoesNotContain(model.Lanes, lane => lane.Id == review.Id);
        Assert.Contains(model.TasksIn(receiving), task => task.Title == "Contact page copy");
    }

    [Fact]
    public void ArchiveRestoreAndDelete()
    {
        using var temp = new TempStore(seeded: true);
        var settings = AppSettings.InMemory();
        var model = temp.Model(settings);
        var web = model.Projects[0];
        model.Destination = Destination.Project(web.Id);
        var contact = model.Tasks.First(task => task.Title == "Contact page copy");
        model.SelectedTaskId = contact.Id;
        model.ArchiveTask(contact);
        Assert.Null(model.SelectedTaskId);
        Assert.True(model.WaitForStore());
        Assert.Single(model.ArchivedTasks(web.Id));
        Assert.False(model.IsPinned(PinKind.Task, contact.Id, web.Id));
        model.RestoreTask(contact);
        Assert.True(model.WaitForStore());
        Assert.Contains(model.Tasks, task => task.Id == contact.Id);

        model.RequestDelete(contact);
        Assert.Equal(contact.Id, model.TaskPendingDeletion?.Id);
        settings.Set(SettingKey.ConfirmDeletes, false);
        model.RequestDelete(contact);
        Assert.True(model.WaitForStore());
        Assert.DoesNotContain(model.Tasks, task => task.Id == contact.Id);
    }

    [Fact]
    public void NewProjectDraftSavesOnlyOnCreate()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.BeginNewProject();
        Assert.NotNull(model.ProjectDraft);
        model.EditDraft(draft => draft with { Name = "Garden" });
        _ = model.DraftKey; // asks the server; the answer arrives in the background
        Assert.True(model.WaitForStore());
        Assert.Equal("GAR", model.DraftKey);
        Assert.Equal(3, temp.Store.Projects(false).Count);
        model.CancelNewProject();
        Assert.Null(model.ProjectDraft);

        model.BeginNewProject();
        model.EditDraft(draft => draft with { Name = "Garden", Key = "gdn", ThemeColors = new() { "#46A758" } });
        model.DraftKeyEdited = true;
        Assert.True(model.CreateDraftProject());
        Assert.True(model.WaitForStore());
        Assert.Null(model.ProjectDraft);
        var garden = model.SelectedProject!;
        Assert.Equal("GDN", garden.Key);
        Assert.Equal(new[] { "#46A758" }, garden.ThemeColors);
        Assert.Equal(ProjectTab.Overview, model.ProjectTab);
    }

    [Fact]
    public void PinsResolveToTheirItems()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        var web = model.Projects[0];
        var items = model.PinnedItems(web.Id);
        Assert.Equal("Contact page copy", items[0].Task?.Title);
        Assert.Equal("Launch", items[1].Module?.Name);
        model.MovePin(items[1].Pin.Id, 0);
        Assert.Equal("Launch", model.PinnedItems(web.Id)[0].Module?.Name);
    }

    [Fact]
    public void PicksUpOutsideChanges()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.Destination = Destination.Project(model.Projects[0].Id);
        Assert.True(model.WaitForStore());
        WaitFor(() => temp.Store.ConnectionState == ConnectionState.Connected);
        model.PollOutsideChanges();
        Assert.True(model.WaitForStore());
        var before = temp.Store.DataVersion();
        using (var agent = temp.Server.Connect(listen: false))
        {
            agent.CreateTask(model.Lanes[1].Id, "Written by an agent", false);
        }
        Assert.True(WaitFor(() => temp.Store.DataVersion() != before), "the server announces the change");
        model.IsDragging = true;
        Assert.False(model.PollOutsideChanges());
        model.IsDragging = false;
        Assert.True(model.PollOutsideChanges());
        Assert.True(model.WaitForStore());
        Assert.Contains(model.Tasks, task => task.Title == "Written by an agent");
    }

    [Fact]
    public void ErrorsShowAsMessages()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        var web = model.Projects[0];
        Assert.False(model.UpdateProject(web with { Key = "READ" }));
        Assert.False(string.IsNullOrEmpty(model.ErrorMessage));
    }

    [Fact]
    public void PaletteCommandsMatchWordPrefixes()
    {
        using var temp = new TempStore(seeded: true);
        var model = temp.Model();
        model.Destination = Destination.Project(model.Projects[0].Id);
        Assert.Contains(PaletteCommand.Matching(model, "new work"), command => command.Id == "new-task");
        Assert.Contains(PaletteCommand.Matching(model, "swi read"), command => command.Title == "Switch to Reading List");
        Assert.Empty(PaletteCommand.Matching(model, "ork"));
        model.SelectedTaskId = model.Tasks[0].Id;
        var done = PaletteCommand.Available(model).Single(command => command.Id == "task-done");
        done.Run(model);
        Assert.True(model.WaitForStore());
        Assert.Equal(TaskStatus.Done, model.Tasks.First(task => task.Id == model.SelectedTaskId || task.Title == "Dark mode for the blog").Status);
        PaletteCommand.Available(model).Single(command => command.Id == "tab-Modules").Run(model);
        Assert.Equal(ProjectTab.Modules, model.ProjectTab);
    }

    private static bool WaitFor(Func<bool> condition, int seconds = 10)
    {
        var deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            if (condition()) return true;
            Thread.Sleep(20);
        }
        return condition();
    }
}
