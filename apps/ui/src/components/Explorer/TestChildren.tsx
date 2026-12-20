import React from "react";
import { Box } from "@mui/material";
import { ExplorerTreeNode } from "./ExplorerTreeNode";
import type { ExplorerNode } from "./types";

export type TestChildrenByParent = ReadonlyMap<string, readonly ExplorerNode[]>;

interface TestChildrenProps {
  parentId: string;
  testChildrenByParent: TestChildrenByParent;
  expandedNodes: Set<string>;
  selectedNodeId?: string;
  onToggleNode: (nodeId: string) => void;
  onSelectNode: (node: ExplorerNode) => void;
  organizationId: string;
  projectId: string;
  parentDepth: number;
}

/**
 * Renders the Tests nested directly under a Feature or another Test, in the
 * order the map holds them (tree order), expanding suites recursively.
 */
export const TestChildren: React.FC<TestChildrenProps> = ({
  parentId,
  testChildrenByParent,
  expandedNodes,
  selectedNodeId,
  onToggleNode,
  onSelectNode,
  organizationId,
  projectId,
  parentDepth,
}) => {
  const children = testChildrenByParent.get(parentId) ?? [];

  return (
    <>
      {children.map((child) => {
        const node = { ...child, depth: parentDepth + 1 };
        const isExpanded = expandedNodes.has(node.id);

        return (
          <Box key={node.id}>
            <ExplorerTreeNode
              node={node}
              isExpanded={isExpanded}
              isSelected={selectedNodeId === node.id}
              onToggle={() => onToggleNode(node.id)}
              onSelect={() => onSelectNode(node)}
              organizationId={organizationId}
              projectId={projectId}
            />
            {isExpanded && node.hasChildren && (
              <Box sx={{ pl: 1 }}>
                <TestChildren
                  parentId={node.id}
                  testChildrenByParent={testChildrenByParent}
                  expandedNodes={expandedNodes}
                  selectedNodeId={selectedNodeId}
                  onToggleNode={onToggleNode}
                  onSelectNode={onSelectNode}
                  organizationId={organizationId}
                  projectId={projectId}
                  parentDepth={node.depth}
                />
              </Box>
            )}
          </Box>
        );
      })}
    </>
  );
};
